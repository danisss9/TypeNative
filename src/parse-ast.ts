// Unified AST adapter: converts a TypeScript compiler AST (from either the
// `typescript` npm package under Node or the vendored TypeScript compiler
// embedded in the native binary) into the normalized JSON AST shape that
// src/transpiler.ts consumes.
//
// Transpilable by TypeNative itself: uses only standalone compiler functions
// (ts.createSourceFile, ts.getTokenPosOfNode, ts.getLineAndCharacterOfPosition,
// ts.idText) so it does not rely on services.ts prototype getters.

export type AstParser = (code: string, tsx: boolean) => any;

export interface TsLineAndChar {
  line: number;
  character: number;
}

// Narrow compiler surface shared by Node's `typescript` package and the
// vendored TypeScript compiler embedded in src/native/ts-vendor.ts.
export interface TsCompiler {
  SyntaxKind: Record<string, any>;
  ScriptTarget: Record<string, any>;
  ScriptKind: Record<string, any>;
  ModuleKind: Record<string, any>;
  ModuleResolutionKind: Record<string, any>;
  JsxEmit: Record<string, any>;
  DiagnosticCategory: Record<string, any>;
  sys: any;
  createSourceFile: (
    fileName: string,
    sourceText: string,
    languageVersion: number,
    setParentNodes: boolean,
    scriptKind: number
  ) => any;
  getTokenPosOfNode: (node: any, sourceFile: any) => number;
  getLineAndCharacterOfPosition: (sourceFile: any, pos: number) => TsLineAndChar;
  idText: (node: any) => string;
  findConfigFile: (searchPath: string, fileExists: (fileName: string) => boolean) => string | undefined;
  getParsedCommandLineOfConfigFile: (configFileName: string, optionsToExtend: any, host: any) => any;
  createCompilerHost: (options: any, setParentNodes: boolean) => any;
  createProgram: (rootNames: string[], options: any, host: any, oldProgram: any) => any;
  getPreEmitDiagnostics: (program: any) => readonly any[];
  flattenDiagnosticMessageText: (diag: any, newLine: string) => string;
}

// Internal ts.Node bookkeeping properties (parser, binder, checker) that must
// not leak into the normalized AST.
const SKIP_PROPS = new Set<string>([
  'pos',
  'end',
  'flags',
  'modifierFlagsCache',
  'transformFlags',
  'parent',
  'original',
  'symbol',
  'id',
  'jsDoc',
  'jsDocCache',
  'flowNode',
  'flowNodeWhenFalse',
  'flowNodeWhenTrue',
  'endFlowNode',
  'returnFlowNode',
  'possiblyExhaustive',
  'locals',
  'nextContainer',
  'contextFlags',
  'parserContextFlags',
  'excludeFlags',
  'modifierFlags',
  'flowId',
  'symbolCount',
  'identifierCount',
  'nodeCount',
  'nodeArrayCache',
  'parsedByParser',
  'autoGenerateKind',
  'autoGenerateId',
  'emitNode',
  'localSymbol',
  // 'text'/'escapedText' are only emitted for token-like kinds (TEXT_KINDS);
  // SourceFile.text would otherwise leak the whole source into the AST
  'text',
  'escapedText',
  'endOfFileToken',
  'externalModuleIndicator',
  'commonJsModuleIndicator',
  'localJsxNamespace',
  'localJsxFactory',
  'localJsxFragmentFactory'
]);

// var / let / const / using / await using (await using sets Const | Using)
function declarationKind(flags: number): string {
  if ((flags & 6) === 6) return 'await using';
  if (flags & 4) return 'using';
  if (flags & 2) return 'const';
  if (flags & 1) return 'let';
  return 'var';
}

function isAstNode(v: any): boolean {
  return typeof v === 'object' && v !== null && typeof v.kind === 'number' && typeof v.pos === 'number';
}

export function createAstParser(
  ts: TsCompiler,
  getCachedSourceFile?: (code: string, tsx: boolean) => any
): AstParser {
  const SK = ts.SyntaxKind;
  const SK_SourceFile: number = SK.SourceFile;
  const SK_Identifier: number = SK.Identifier;
  const SK_PrivateIdentifier: number = SK.PrivateIdentifier;
  const SK_VariableDeclarationList: number = SK.VariableDeclarationList;

  const TEXT_KINDS = new Set<number>([
    SK_Identifier,
    SK_PrivateIdentifier,
    SK.StringLiteral,
    SK.NumericLiteral,
    SK.BigIntLiteral,
    SK.NoSubstitutionTemplateLiteral,
    SK.RegularExpressionLiteral,
    SK.TemplateHead,
    SK.TemplateMiddle,
    SK.TemplateTail,
    SK.JsxText
  ]);

  // Reverse enum map preferring canonical names over aliases
  // (e.g. ts.SyntaxKind[9] is "FirstLiteralToken", the alias of NumericLiteral)
  const KIND_NAMES = new Map<number, string>();
  const skKeys = Object.keys(SK);
  for (let i = 0; i < skKeys.length; i++) {
    const key = skKeys[i];
    const val = SK[key];
    if (typeof val === 'number' && !KIND_NAMES.has(val)) {
      KIND_NAMES.set(val, key);
    }
  }

  let currentSourceFile: any = null;

  function kindName(kind: number): string {
    return KIND_NAMES.get(kind) ?? String(kind);
  }

  function convertNode(node: any): any {
    const kind: number = node.kind;
    if (kind === SK_SourceFile) {
      const rawStmts: any[] = node.statements ?? [];
      const stmts: any[] = [];
      for (let i = 0; i < rawStmts.length; i++) {
        const stmt = rawStmts[i];
        if (isAstNode(stmt)) stmts.push(convertNode(stmt));
      }
      return { kind: 'SourceFile', statements: stmts };
    }

    const obj: any = { kind: kindName(kind) };
    // 1-based line and column of the node's first token (UTF-16 units);
    // the transpiler maps Go positions back to them.
    if (node.pos >= 0) {
      const tokenPos = ts.getTokenPosOfNode(node, currentSourceFile);
      const start = ts.getLineAndCharacterOfPosition(currentSourceFile, tokenPos);
      obj.line = start.line + 1;
      obj.column = start.character + 1;
      // where it ends (exclusive): node:test coverage ranges
      const end = ts.getLineAndCharacterOfPosition(currentSourceFile, node.end);
      obj.endLine = end.line + 1;
      obj.endColumn = end.character + 1;
    }

    if (kind === SK_Identifier || kind === SK_PrivateIdentifier) {
      obj.text = ts.idText(node);
    } else if (TEXT_KINDS.has(kind)) {
      obj.text = node.text ?? node.escapedText;
    }

    if (kind === SK_VariableDeclarationList) {
      obj.declarationKind = declarationKind(node.flags);
    }

    const keys = Object.keys(node);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (SKIP_PROPS.has(key)) continue;
      const v = node[key];
      if (v === null || v === undefined || typeof v === 'function') continue;
      if (isAstNode(v)) {
        obj[key] = convertNode(v);
      } else if (Array.isArray(v)) {
        const items: any[] = v;
        const arr: any[] = [];
        for (let j = 0; j < items.length; j++) {
          const el = items[j];
          if (isAstNode(el)) arr.push(convertNode(el));
        }
        if (arr.length > 0) obj[key] = arr;
      } else if (typeof v === 'number' && (key === 'operator' || key === 'token')) {
        // operator / heritage-clause token: emit the kind name
        obj[key] = kindName(v);
      } else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        if (key !== 'kind') obj[key] = v;
      }
    }
    return obj;
  }

  return function parseAstJson(code: string, tsx: boolean): any {
    let sourceFile: any = getCachedSourceFile ? getCachedSourceFile(code, tsx) : null;
    if (!sourceFile) {
      sourceFile = tsx
        ? ts.createSourceFile('main.tsx', code, ts.ScriptTarget.ES2025, true, ts.ScriptKind.TSX)
        : ts.createSourceFile('main.ts', code, ts.ScriptTarget.ES2025, true, ts.ScriptKind.TS);
    }
    currentSourceFile = sourceFile;
    const out = convertNode(sourceFile);
    currentSourceFile = null;
    return out;
  };
}
