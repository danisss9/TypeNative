// Unified type-checker: builds a TypeScript program for the entry file using
// either the `typescript` npm package (Node CLI) or the vendored TypeScript
// compiler embedded directly in the self-hosted native binary.
//
// Transpilable by TypeNative itself: avoids `{ ...ts.sys }` method spreading
// and uses standalone `ts.getLineAndCharacterOfPosition`.

import fs from 'node:fs';
import path from 'node:path';
import type { TypeCheckDiagnostic } from './index.js';
import type { TsCompiler } from './parse-ast.js';
import { discoverProjectGoDts, findGoLibsRoot } from './go/libs.js';

// The bundled declarations that replace the default lib (types/ in the package)
const TYPENATIVE_TYPES = ['typenative.d.ts', 'typenative-go.d.ts', 'typenative-npm.d.ts'];

// TS18003: "No inputs were found in config file" (only the entry is checked)
const NO_INPUTS_FOUND = 18003;
// An import with no type declarations (plain JavaScript): typed any under --allow-js
const UNTYPED_MODULE = 7016;

interface CachedContext {
  options: any;
  dtsRoots: string[];
  configErrors: TypeCheckDiagnostic[];
  host: any;
  oldProgram: any;
}

export interface TypeCheckerSession {
  typeCheck: (entry: string, typesDir: string, allowJs?: boolean) => TypeCheckDiagnostic[];
  getCachedSourceFile: (code: string, tsx: boolean) => any;
}

// Locates standard TypeScript lib.*.d.ts declarations on disk for the native
// compiler binary (matching examples/tsc/main.ts):
//   1. $TS_LIB_DIR (if set),
//   2. `<execDir>/lib` (populated by `npm run build:native` as `native/lib/`),
//   3. `<execDir>`,
//   4. `<execDir>/../lib`,
//   5. `<execDir>/../node_modules/typescript/lib` (dev checkout layout), or
//   6. `<cwd>/node_modules/typescript/lib`.
export function resolveTsLibDir(): string | null {
  const candidates: string[] = [];
  const envDir = process.env.TS_LIB_DIR;
  if (envDir) candidates.push(path.resolve(envDir));

  const execFile = path.resolve(process.execPath || process.argv[0] || '.');
  const execDir = path.dirname(execFile);

  candidates.push(
    path.join(execDir, 'lib'),
    execDir,
    path.resolve(execDir, '..', 'lib'),
    path.resolve(execDir, '..', 'node_modules', 'typescript', 'lib'),
    path.resolve(process.cwd(), 'node_modules', 'typescript', 'lib')
  );

  for (let i = 0; i < candidates.length; i++) {
    const dir = candidates[i];
    if (fs.existsSync(path.join(dir, 'lib.es5.d.ts'))) {
      return dir;
    }
  }
  return null;
}

export function createTypeChecker(
  ts: TsCompiler,
  resolveLibDir?: () => string | null
): TypeCheckerSession {
  let libConfigured = false;
  const contextCache = new Map<string, CachedContext>();
  const lastSourceFiles = new Map<string, any>();

  function ensureLibDir(): void {
    if (libConfigured || !resolveLibDir) return;
    libConfigured = true;
    const libDir = resolveLibDir();
    if (libDir) {
      const executingPath = path.join(libDir, 'tsc.js');
      ts.sys.getExecutingFilePath = () => executingPath;
    }
  }

  function toDiagnostic(d: any): TypeCheckDiagnostic {
    const out: TypeCheckDiagnostic = {
      file: '',
      line: 0,
      column: 0,
      code: d.code,
      message: ts.flattenDiagnosticMessageText(d.messageText, '\n')
    };
    if (d.file && d.start !== undefined) {
      const start = ts.getLineAndCharacterOfPosition(d.file, d.start);
      out.file = d.file.fileName;
      out.line = start.line + 1;
      out.column = start.character + 1;
    }
    return out;
  }

  function getContext(entryDir: string, typesDir: string): { ctx: CachedContext | null; errors: TypeCheckDiagnostic[] } {
    ensureLibDir();
    const configPath: string | undefined = ts.findConfigFile(entryDir, (p: string) => ts.sys.fileExists(p));
    const goLibsRoot = findGoLibsRoot(entryDir);
    const extraGoDts = goLibsRoot ? discoverProjectGoDts(goLibsRoot) : [];
    const key = `${configPath ?? `default:${typesDir}`}::${extraGoDts.join('|')}`;
    const cached = contextCache.get(key);
    if (cached) return { ctx: cached, errors: [...cached.configErrors] };

    const configErrors: TypeCheckDiagnostic[] = [];
    const dtsRoots: string[] = [];
    let options: any;

    if (configPath) {
      const parseConfigHost = {
        useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
        readDirectory: (
          rootDir: string,
          extensions: readonly string[],
          excludes: readonly string[] | undefined,
          includes: readonly string[],
          depth?: number
        ) => ts.sys.readDirectory(rootDir, extensions, excludes, includes, depth),
        fileExists: (p: string) => ts.sys.fileExists(p),
        readFile: (p: string, enc?: string) => ts.sys.readFile(p, enc),
        getCurrentDirectory: () => ts.sys.getCurrentDirectory(),
        onUnRecoverableConfigFileDiagnostic: (d: any) => {
          configErrors.push(toDiagnostic(d));
        }
      };
      const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, parseConfigHost);
      if (!parsed) return { ctx: null, errors: configErrors };
      const parsedErrors: any[] = parsed.errors ?? [];
      for (let i = 0; i < parsedErrors.length; i++) {
        const d = parsedErrors[i];
        if (d.code !== NO_INPUTS_FOUND) configErrors.push(toDiagnostic(d));
      }
      options = Object.assign({}, parsed.options, { noEmit: true });
      const fileNames: string[] = parsed.fileNames ?? [];
      for (let i = 0; i < fileNames.length; i++) {
        if (fileNames[i].endsWith('.d.ts')) dtsRoots.push(fileNames[i]);
      }
    } else {
      options = {
        target: ts.ScriptTarget.ES2025,
        useDefineForClassFields: false,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        lib: [],
        types: [],
        strict: true,
        noImplicitAny: true,
        allowSyntheticDefaultImports: true,
        allowImportingTsExtensions: true,
        resolveJsonModule: true,
        jsx: ts.JsxEmit.Preserve,
        skipLibCheck: true,
        noEmit: true
      };
      for (let i = 0; i < TYPENATIVE_TYPES.length; i++) {
        dtsRoots.push(path.join(typesDir, TYPENATIVE_TYPES[i]));
      }
    }

    if (extraGoDts.length > 0) {
      const seenDts = new Set<string>();
      for (let i = 0; i < dtsRoots.length; i++) {
        seenDts.add(path.resolve(dtsRoots[i]).split('\\').join('/').toLowerCase());
      }
      for (let i = 0; i < extraGoDts.length; i++) {
        const norm = path.resolve(extraGoDts[i]).split('\\').join('/').toLowerCase();
        if (!seenDts.has(norm)) {
          seenDts.add(norm);
          dtsRoots.push(extraGoDts[i]);
        }
      }
    }

    // Reuse parsed .d.ts SourceFiles across checks in the same process (e.g.
    // worker pools) so types/*.d.ts (~900 KB) isn't re-parsed for every probe.
    const host = ts.createCompilerHost(options, true);
    const sfCache = new Map<string, any>();
    const origGetSourceFile = host.getSourceFile;
    host.getSourceFile = (
      fileName: string,
      languageVersion: any,
      onError?: any,
      shouldCreateNewSourceFile?: any
    ) => {
      if (fileName.endsWith('.d.ts')) {
        let sf = sfCache.get(fileName);
        if (!sf) {
          sf = origGetSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);
          if (sf) sfCache.set(fileName, sf);
        }
        return sf;
      }
      return origGetSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);
    };

    const ctx: CachedContext = { options, dtsRoots, configErrors, host, oldProgram: undefined };
    contextCache.set(key, ctx);
    return { ctx, errors: [...configErrors] };
  }

  // Type-checks entry with the nearest tsconfig.json's options (or TypeNative's
  // defaults, typed by typesDir). The program's roots are the entry plus the
  // config's .d.ts files, so other entry points in the same project don't
  // redeclare each other's globals. allowJs (--allow-js) accepts imports of
  // untyped JavaScript, as any.
  function typeCheck(entry: string, typesDir: string, allowJs: boolean = false): TypeCheckDiagnostic[] {
    const entryPath = path.resolve(entry);
    const result = getContext(path.dirname(entryPath), typesDir);
    const ctx = result.ctx;
    const out = result.errors;
    if (!ctx) return out;

    const rootNames = [entryPath, ...ctx.dtsRoots];
    const program = ts.createProgram(rootNames, ctx.options, ctx.host, ctx.oldProgram);
    const sfs: any[] = program.getSourceFiles() ?? [];

    // Expose parsed project SourceFiles so createAstParser skips re-parsing
    // files that were already parsed at ES2025+ without syntax errors.
    lastSourceFiles.clear();
    if (sfs.length <= 250) {
      const es2025: number = ts.ScriptTarget.ES2025;
      for (let i = 0; i < sfs.length; i++) {
        const sf = sfs[i];
        if (!sf || sf.isDeclarationFile || typeof sf.text !== 'string') continue;
        if (typeof sf.languageVersion === 'number' && sf.languageVersion < es2025) continue;
        if (sf.parseDiagnostics && sf.parseDiagnostics.length > 0) continue;
        const isTsx = sf.scriptKind === ts.ScriptKind.TSX || sf.scriptKind === ts.ScriptKind.JSX;
        lastSourceFiles.set((isTsx ? '1:' : '0:') + sf.text, sf);
      }
    }

    // Don't retain a huge multi-module Program (e.g. examples/react-compiler) in
    // memory across transpilation and `go build`, where RAM is tight on CI.
    ctx.oldProgram = sfs.length <= 50 ? program : undefined;

    const diagnostics: readonly any[] = ts.getPreEmitDiagnostics(program) ?? [];
    for (let i = 0; i < diagnostics.length; i++) {
      const d = diagnostics[i];
      if (d.category !== ts.DiagnosticCategory.Error) continue;
      if (allowJs && d.code === UNTYPED_MODULE) continue;
      out.push(toDiagnostic(d));
    }
    return out;
  }

  function getCachedSourceFile(code: string, tsx: boolean): any {
    const key = (tsx ? '1:' : '0:') + code;
    const sf = lastSourceFiles.get(key) ?? null;
    if (sf) lastSourceFiles.delete(key);
    return sf;
  }

  return { typeCheck, getCachedSourceFile };
}
