// Third-party Go library manager (`typenative --install-lib`):
//   - Manages the project Go module workspace at `.typenative/go/`
//   - Invokes `golibgen` to emit per-library `.d.ts` files under `types/go/`
//     and compact bridge metadata at `.typenative/go/metadata.json`
//   - Discovers installed Go libraries, `.d.ts` declarations, and `go.mod`
//     requirements at compile & type-check time
//
// Kept free of Node-only dependencies so this module transpiles cleanly in
// TypeNative's self-hosted compiler (`src/native/main.ts`).

import fs from 'node:fs';
import path from 'node:path';

export interface LibCommandResult {
  stdout: string;
  stderr: string;
  status: number;
}

export interface InstallGoLibsOptions {
  cwd: string;
  golibgenDir: string;
  minGoVersion: string;
  runCommand: (name: string, args: string[]) => LibCommandResult;
}

export interface GoLibPackageEntry {
  path: string;
  name: string;
  module?: string;
  version?: string;
  dtsFile: string;
  transitive?: boolean;
}

export interface GoLibsManifest {
  version: number;
  goVersion?: string;
  directPackages: string[];
  transitivePackages: string[];
  dtsFiles: string[];
  packages: GoLibPackageEntry[];
}

export interface ParsedGoModRequire {
  path: string;
  version: string;
}

export interface ParsedGoMod {
  goVersion: string;
  modules: ParsedGoModRequire[];
}

export function goLibsWorkspaceDir(projectRoot: string): string {
  return path.join(projectRoot, '.typenative', 'go');
}

export function goLibsDtsDir(projectRoot: string): string {
  return path.join(projectRoot, 'types', 'go');
}

// Walk up from startDir looking for a directory containing `.typenative/go/metadata.json`
// or `.typenative/go/go.mod`.
export function findGoLibsRoot(startDir: string): string | null {
  let dir = path.resolve(startDir);
  while (true) {
    const ws = goLibsWorkspaceDir(dir);
    if (fs.existsSync(path.join(ws, 'metadata.json')) || fs.existsSync(path.join(ws, 'go.mod'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// Find the project root where `--install-lib` should write `.typenative/go/` and `types/go/`:
// nearest `.typenative/go/`, `package.json`, or `tsconfig.json`, falling back to startDir.
export function findProjectRoot(startDir: string): string {
  const existing = findGoLibsRoot(startDir);
  if (existing) return existing;
  let dir = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(dir, 'package.json')) || fs.existsSync(path.join(dir, 'tsconfig.json'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(startDir);
    dir = parent;
  }
}

// Load compact Go bridge metadata (`pkgPath -> encodedLines`) from `.typenative/go/metadata.json`.
export function loadExternalGoMetadata(projectRoot: string): Record<string, string> {
  const metaPath = path.join(goLibsWorkspaceDir(projectRoot), 'metadata.json');
  if (!fs.existsSync(metaPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const key of Object.keys(parsed)) {
      const val = parsed[key];
      if (typeof val === 'string') out[key] = val;
    }
    return out;
  } catch {
    return {};
  }
}

// Recursively collect all `*.d.ts` files under `<projectRoot>/types/go/`.
export function discoverProjectGoDts(projectRoot: string): string[] {
  const root = goLibsDtsDir(projectRoot);
  if (!fs.existsSync(root)) return [];
  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = path.join(dir, name);
      let stat: any;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        walk(full);
      } else if (name.endsWith('.d.ts')) {
        out.push(full);
      }
    }
  };
  walk(root);
  out.sort();
  return out;
}

// Parse `go <ver>` and `require` directives from a go.mod file.
export function parseGoModRequires(goModPath: string): ParsedGoMod {
  const result: ParsedGoMod = { goVersion: '', modules: [] };
  if (!fs.existsSync(goModPath)) return result;
  const content = fs.readFileSync(goModPath, 'utf-8');
  let inRequire = false;
  for (const rawLine of content.split('\n')) {
    const commentIdx = rawLine.indexOf('//');
    const line = (commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine).trim();
    if (!line) continue;
    if (inRequire) {
      if (line === ')') {
        inRequire = false;
        continue;
      }
      const parts = line.split(/\s+/);
      if (parts.length >= 2) {
        result.modules.push({ path: parts[0], version: parts[1] });
      }
      continue;
    }
    if (line.startsWith('go ')) {
      result.goVersion = line.slice(3).trim();
      continue;
    }
    if (line === 'require (' || line.startsWith('require (')) {
      inRequire = true;
      continue;
    }
    if (line.startsWith('require ')) {
      const parts = line.slice(8).trim().split(/\s+/);
      if (parts.length >= 2) {
        result.modules.push({ path: parts[0], version: parts[1] });
      }
    }
  }
  return result;
}

export function normalizeGoVersion(v: string): string {
  const trimmed = v.trim();
  if (/^\d+\.\d+$/.test(trimmed)) return `${trimmed}.0`;
  return trimmed;
}

// Compare two Go version strings ("1.26.0" vs "1.25") or semver strings ("v1.6.0" vs "v1.10.2").
export function compareGoSemver(a: string, b: string): number {
  if (a === b) return 0;
  if (!b) return 1;
  if (!a) return -1;
  const stripV = (s: string): string => (s.startsWith('v') ? s.slice(1) : s);
  const splitPre = (s: string): { core: string; pre: string } => {
    const dash = s.indexOf('-');
    if (dash < 0) return { core: s, pre: '' };
    return { core: s.slice(0, dash), pre: s.slice(dash + 1) };
  };
  const sa = splitPre(stripV(a));
  const sb = splitPre(stripV(b));
  const pa = sa.core.split('.');
  const pb = sb.core.split('.');
  const len = pa.length > pb.length ? pa.length : pb.length;
  for (let i = 0; i < len; i++) {
    const na = i < pa.length ? parseInt(pa[i], 10) || 0 : 0;
    const nb = i < pb.length ? parseInt(pb[i], 10) || 0 : 0;
    if (na !== nb) return na > nb ? 1 : -1;
  }
  if (sa.pre === sb.pre) {
    if (pa.length !== pb.length) return pa.length > pb.length ? 1 : -1;
    return 0;
  }
  // Release beats pre-release (v1.0.0 > v1.0.0-alpha)
  if (sa.pre === '') return 1;
  if (sb.pre === '') return -1;
  return sa.pre > sb.pre ? 1 : -1;
}

function isInternalOrVendor(pkgPath: string): boolean {
  return (
    pkgPath === 'internal' ||
    pkgPath.startsWith('internal/') ||
    pkgPath.includes('/internal/') ||
    pkgPath.endsWith('/internal') ||
    pkgPath.startsWith('vendor/') ||
    pkgPath.includes('/vendor/')
  );
}

interface ListedPkg {
  importPath: string;
  name: string;
  error: string;
  goFiles: number;
  cgoFiles: number;
}

function listWorkspacePackages(
  workspaceDir: string,
  pattern: string,
  runCommand: (name: string, args: string[]) => LibCommandResult
): { pkgs: ListedPkg[]; stderr: string; status: number } {
  const fmt = '{{.ImportPath}}|{{.Name}}|{{if .Error}}{{.Error.Err}}{{end}}|{{len .GoFiles}}|{{len .CgoFiles}}';
  const prevCgo = process.env.CGO_ENABLED;
  process.env.CGO_ENABLED = '0';
  let res: LibCommandResult;
  try {
    res = runCommand('go', ['-C', workspaceDir, 'list', '-e', '-f', fmt, pattern]);
  } finally {
    if (prevCgo === undefined) delete process.env.CGO_ENABLED;
    else process.env.CGO_ENABLED = prevCgo;
  }
  const pkgs: ListedPkg[] = [];
  for (const raw of (res.stdout ?? '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split('|');
    if (parts.length < 5) continue;
    const cgoFiles = parseInt(parts[parts.length - 1], 10) || 0;
    const goFiles = parseInt(parts[parts.length - 2], 10) || 0;
    const importPath = parts[0];
    const name = parts[1];
    const errText = parts.slice(2, parts.length - 2).join('|');
    pkgs.push({ importPath, name, error: errText, goFiles, cgoFiles });
  }
  return { pkgs, stderr: res.stderr ?? '', status: res.status };
}

function readExistingManifest(manifestPath: string): GoLibsManifest | null {
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      version: typeof parsed.version === 'number' ? parsed.version : 1,
      goVersion: typeof parsed.goVersion === 'string' ? parsed.goVersion : '',
      directPackages: Array.isArray(parsed.directPackages) ? parsed.directPackages : [],
      transitivePackages: Array.isArray(parsed.transitivePackages) ? parsed.transitivePackages : [],
      dtsFiles: Array.isArray(parsed.dtsFiles) ? parsed.dtsFiles : [],
      packages: Array.isArray(parsed.packages) ? parsed.packages : []
    };
  } catch {
    return null;
  }
}

function writeToolsImportsGo(workspaceDir: string, packages: string[]): void {
  const sorted = [...packages].sort();
  let body = '// Code generated by typenative --install-lib. DO NOT EDIT.\n';
  body += 'package tnlibs\n';
  if (sorted.length > 0) {
    body += '\nimport (\n';
    for (const pkg of sorted) {
      body += `\t_ "${pkg}"\n`;
    }
    body += ')\n';
  }
  fs.writeFileSync(path.join(workspaceDir, 'tools_imports.go'), body);
}

function warnIfTsConfigExcludesTypesGo(projectRoot: string): void {
  const tsconfigPath = path.join(projectRoot, 'tsconfig.json');
  if (!fs.existsSync(tsconfigPath)) return;
  try {
    const raw = fs.readFileSync(tsconfigPath, 'utf-8');
    // Strip single-line comments before parsing simple tsconfig JSON
    const cleaned = raw.replace(/^\s*\/\/.*$/gm, '');
    const cfg = JSON.parse(cleaned);
    if (!cfg || !Array.isArray(cfg.include)) return;
    const includes: string[] = cfg.include;
    const coversTypesGo = includes.some(
      (pat: string) =>
        pat === '**/*.ts' ||
        pat === '**/*' ||
        pat === 'types/**/*' ||
        pat === 'types/**/*.ts' ||
        pat === 'types/**/*.d.ts' ||
        pat.startsWith('types/go')
    );
    if (!coversTypesGo) {
      console.warn(
        `note: your tsconfig.json "include" does not appear to cover "types/go/**/*.d.ts"; ` +
          `add "types/go/**/*.d.ts" to "include" for IDE/VS Code autocomplete.`
      );
    }
  } catch {
    /* non-JSONC tsconfig; skip hint */
  }
}

// Install (or sync) third-party Go libraries for the current project.
export function installGoLibs(specs: string[], opts: InstallGoLibsOptions): void {
  const projectRoot = findProjectRoot(opts.cwd);
  const workspaceDir = goLibsWorkspaceDir(projectRoot);
  const dtsDir = goLibsDtsDir(projectRoot);
  const goModPath = path.join(workspaceDir, 'go.mod');
  const manifestPath = path.join(workspaceDir, 'libs.json');
  const metaOutPath = path.join(workspaceDir, 'metadata.json');

  const existingManifest = readExistingManifest(manifestPath);
  const directSet = new Set<string>(existingManifest ? existingManifest.directPackages : []);

  if (specs.length === 0) {
    // Bare `--install-lib`: sync / regenerate from existing `.typenative/go/libs.json`
    if (directSet.size === 0) {
      console.error(
        `error: --install-lib needs a Go library path (e.g. typenative --install-lib github.com/google/uuid), ` +
          `or an existing .typenative/go/libs.json to sync`
      );
      process.exit(1);
    }
    console.log(`Syncing ${directSet.size} Go library package(s)...`);
    if (fs.existsSync(goModPath)) {
      const dl = opts.runCommand('go', ['-C', workspaceDir, 'mod', 'download']);
      if (dl.status !== 0) {
        console.error('error: go mod download failed:');
        if (dl.stderr) console.error(dl.stderr.trim());
        process.exit(1);
      }
    }
  } else {
    fs.mkdirSync(workspaceDir, { recursive: true });
    if (!fs.existsSync(goModPath)) {
      fs.writeFileSync(goModPath, `module tnlibs\n\ngo ${normalizeGoVersion(opts.minGoVersion)}\n`);
    }

    for (const rawSpec of specs) {
      const trimmed = rawSpec.trim();
      const spec = trimmed.startsWith('go:') ? trimmed.slice(3) : trimmed;
      if (!spec || (!spec.includes('.') && !spec.includes('/'))) {
        console.error(
          `error: '${rawSpec}' does not look like a third-party Go module or package path ` +
            `(expected e.g. github.com/google/uuid or gopkg.in/yaml.v3@v3.0.1)`
        );
        process.exit(1);
      }

      const atIdx = spec.indexOf('@');
      const pkgPattern = atIdx >= 0 ? spec.slice(0, atIdx) : spec;
      const isWildcard = pkgPattern.endsWith('/...');
      const basePath = isWildcard ? pkgPattern.slice(0, -4) : pkgPattern;

      console.log(`Installing Go library ${spec}...`);
      const getRes = opts.runCommand('go', ['-C', workspaceDir, 'get', spec]);
      if (getRes.status !== 0) {
        console.error(`error: failed to install '${spec}':`);
        if (getRes.stderr) console.error(getRes.stderr.trim());
        else if (getRes.stdout) console.error(getRes.stdout.trim());
        process.exit(1);
      }

      let listed = listWorkspacePackages(workspaceDir, pkgPattern, opts.runCommand);
      let expanded = isWildcard;

      // If the user passed a module root that has no root .go files (e.g. golang.org/x/sync),
      // automatically expand to all non-internal library subpackages under `<path>/...`.
      if (
        !isWildcard &&
        (listed.pkgs.length === 0 ||
          (listed.pkgs.length === 1 &&
            listed.pkgs[0].goFiles === 0 &&
            listed.pkgs[0].cgoFiles === 0 &&
            listed.pkgs[0].error !== ''))
      ) {
        const subListed = listWorkspacePackages(workspaceDir, `${basePath}/...`, opts.runCommand);
        const usable = subListed.pkgs.filter(
          (p) =>
            p.importPath !== '' &&
            p.name !== 'main' &&
            p.name !== '' &&
            !isInternalOrVendor(p.importPath) &&
            p.goFiles > 0 &&
            p.error === ''
        );
        if (usable.length > 0) {
          listed = { pkgs: usable, stderr: subListed.stderr, status: 0 };
          expanded = true;
        }
      }

      const resolved: string[] = [];
      for (const p of listed.pkgs) {
        if (!p.importPath) continue;
        if (expanded) {
          if (p.name === 'main' || p.name === '' || isInternalOrVendor(p.importPath)) continue;
          if (p.goFiles === 0) continue;
          if (p.error !== '') continue;
          resolved.push(p.importPath);
          continue;
        }
        if (p.cgoFiles > 0 && p.goFiles === 0) {
          console.error(
            `error: package '${p.importPath}' requires cgo (import "C"), which is not supported by TypeNative (pure-Go libraries only)`
          );
          process.exit(1);
        }
        if (p.error !== '') {
          if (p.cgoFiles > 0 || p.error.toLowerCase().includes('cgo')) {
            console.error(`error: package '${p.importPath}' requires cgo, which is not supported by TypeNative: ${p.error}`);
          } else {
            console.error(`error: cannot resolve Go package '${p.importPath}': ${p.error}`);
          }
          process.exit(1);
        }
        if (p.name === 'main') {
          console.error(`error: '${p.importPath}' is a Go main package (executable) and cannot be imported as a library`);
          process.exit(1);
        }
        resolved.push(p.importPath);
      }

      if (resolved.length === 0) {
        console.error(`error: no importable pure-Go library packages found for '${spec}'`);
        if (listed.stderr.trim()) console.error(listed.stderr.trim());
        process.exit(1);
      }
      for (const p of resolved) directSet.add(p);
    }
  }

  const allDirect = [...directSet].sort();
  writeToolsImportsGo(workspaceDir, allDirect);

  const tidyRes = opts.runCommand('go', ['-C', workspaceDir, 'mod', 'tidy']);
  if (tidyRes.status !== 0) {
    console.error('error: go mod tidy failed:');
    if (tidyRes.stderr) console.error(tidyRes.stderr.trim());
    process.exit(1);
  }

  if (!fs.existsSync(opts.golibgenDir)) {
    console.error(`error: TypeNative Go binding generator not found at ${opts.golibgenDir}`);
    process.exit(1);
  }

  console.log(`Generating TypeScript declarations for ${allDirect.length} package(s)...`);
  const genArgs: string[] = [
    '-C',
    opts.golibgenDir,
    'run',
    '.',
    '--workspace',
    workspaceDir,
    '--dts-dir',
    dtsDir,
    '--meta-out',
    metaOutPath
  ];
  if (fs.existsSync(manifestPath)) {
    genArgs.push('--prev-manifest', manifestPath);
  }
  for (const pkg of allDirect) genArgs.push(pkg);

  const genRes = opts.runCommand('go', genArgs);
  if (genRes.status !== 0) {
    console.error('error: failed to generate Go bindings:');
    if (genRes.stderr) console.error(genRes.stderr.trim());
    else if (genRes.stdout) console.error(genRes.stdout.trim());
    process.exit(1);
  }

  let summary: {
    packages: GoLibPackageEntry[];
    directPackages: string[];
    transitivePackages: string[];
    dtsFiles: string[];
    goVersion?: string;
  };
  try {
    summary = JSON.parse((genRes.stdout ?? '').trim());
  } catch (err) {
    console.error(`error: invalid output from golibgen: ${(err as Error).message}`);
    if (genRes.stdout) console.error(genRes.stdout.trim());
    process.exit(1);
  }

  const manifest: GoLibsManifest = {
    version: 1,
    goVersion: summary.goVersion || opts.minGoVersion,
    directPackages: summary.directPackages ?? allDirect,
    transitivePackages: summary.transitivePackages ?? [],
    dtsFiles: summary.dtsFiles ?? [],
    packages: summary.packages ?? []
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  const directCount = manifest.directPackages.length;
  const transCount = manifest.transitivePackages.length;
  console.log(
    `Generated ${manifest.dtsFiles.length} declaration file(s) in types/go/ ` +
      `(${directCount} direct${transCount > 0 ? `, ${transCount} transitive API dependency` : ''}):`
  );
  for (const pkg of manifest.packages) {
    const ver = pkg.version ? `@${pkg.version}` : '';
    const tag = pkg.transitive ? ' (transitive type dep)' : '';
    console.log(`  - go:${pkg.path}${ver}${tag} -> types/go/${pkg.dtsFile}`);
  }
  if (manifest.packages.length > 0) {
    const first = manifest.packages.find((p) => !p.transitive) ?? manifest.packages[0];
    console.log(`\nUse it in TypeScript:\n  import * as ${first.name} from 'go:${first.path}';`);
  }
  warnIfTsConfigExcludesTypesGo(projectRoot);
}
