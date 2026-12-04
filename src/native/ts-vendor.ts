// Adapter over the vendored TypeScript 6.0.3 compiler (Apache-2.0 upstream
// sources in vendor/typescript/) for the self-hosted native compiler binary.
// Every compiler entry point is wrapped with an explicit signature so calls
// from src/parse-ast.ts and src/typecheck.ts compile to direct Go calls.

import * as ts from '../../vendor/typescript/src/compiler/_namespaces/ts.ts';
import type { TsCompiler } from '../parse-ast.js';

export function createVendorTs(): TsCompiler {
  return {
    SyntaxKind: ts.SyntaxKind as Record<string, any>,
    ScriptTarget: ts.ScriptTarget as Record<string, any>,
    ScriptKind: ts.ScriptKind as Record<string, any>,
    ModuleKind: ts.ModuleKind as Record<string, any>,
    ModuleResolutionKind: ts.ModuleResolutionKind as Record<string, any>,
    JsxEmit: ts.JsxEmit as Record<string, any>,
    DiagnosticCategory: ts.DiagnosticCategory as Record<string, any>,
    sys: ts.sys,
    createSourceFile: (
      fileName: string,
      sourceText: string,
      languageVersion: number,
      setParentNodes: boolean,
      scriptKind: number
    ) => ts.createSourceFile(fileName, sourceText, languageVersion, setParentNodes, scriptKind),
    getTokenPosOfNode: (node: any, sourceFile: any) => ts.getTokenPosOfNode(node, sourceFile),
    getLineAndCharacterOfPosition: (sourceFile: any, pos: number) => {
      const lc = ts.getLineAndCharacterOfPosition(sourceFile, pos);
      return { line: lc.line, character: lc.character };
    },
    idText: (node: any) => ts.idText(node),
    findConfigFile: (searchPath: string, fileExists: (fileName: string) => boolean) =>
      ts.findConfigFile(searchPath, fileExists),
    getParsedCommandLineOfConfigFile: (configFileName: string, optionsToExtend: any, host: any) =>
      ts.getParsedCommandLineOfConfigFile(configFileName, optionsToExtend, host),
    createCompilerHost: (options: any, setParentNodes: boolean) =>
      ts.createCompilerHost(options, setParentNodes),
    createProgram: (rootNames: string[], options: any, host: any, oldProgram: any) =>
      ts.createProgram(rootNames, options, host, oldProgram),
    getPreEmitDiagnostics: (program: any) => ts.getPreEmitDiagnostics(program),
    flattenDiagnosticMessageText: (diag: any, newLine: string) =>
      ts.flattenDiagnosticMessageText(diag, newLine)
  };
}
