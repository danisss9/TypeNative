// Self-hosting entry point: TypeNative compiles this file into the standalone
// native compiler binary (`native/typenative`). Parsing and type-checking run
// directly in-process via the vendored TypeScript 6.0.3 compiler (zero external
// parser process), and interactive prompts use the transpilable sync stdin module.

import path from 'node:path';
import { run, createProject, addPlatformConfig, installLib, parseCliArgs, usage, checkEnvironment } from '../index.js';
import { ask, askMultiline, confirm } from '../prompt.js';
import { VERSION } from '../version.js';
import { createAstParser } from '../parse-ast.js';
import { createTypeChecker, resolveTsLibDir } from '../typecheck.js';
import { createVendorTs } from './ts-vendor.ts';

(function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.error) {
    console.error(`error: ${args.error}\nRun 'typenative --help' for the options.`);
    process.exit(2);
  }
  if (args.help) {
    console.log(usage());
    return;
  }
  if (args.version) {
    console.log(VERSION);
    return;
  }
  if (args.addTarget) {
    addPlatformConfig(args);
    return;
  }
  if (args.installLib) {
    const packageDir = path.join(path.dirname(path.resolve(process.execPath || process.argv[0])), '..');
    const golibgenDir = path.join(packageDir, 'golibgen');
    installLib(args, golibgenDir);
    return;
  }
  const scriptMode = args.script;
  let source: string | null = args.source;
  let output: string | null = args.output;

  if (args.newProject) {
    if (!args.skipChecks) {
      const warnings = checkEnvironment();
      if (warnings.length > 0) {
        for (const warning of warnings) {
          console.warn(`warning: ${warning}`);
        }
        if (!confirm('Continue creating the project anyway?')) {
          console.log('Project creation cancelled.');
          return;
        }
      }
    }
    const projectName = source ?? ask('Enter Project Name:');
    createProject(projectName.trim(), !args.skipInstall);
    return;
  }

  let tsCode: string | null = null;
  if (!scriptMode && !source) {
    source = ask('Enter Path to typescript main file:');
  }
  if (!scriptMode && !output && !args.emitGo && !args.emitAndroid && !args.emitIos) {
    output = ask('Enter Output Path:');
  }
  if (scriptMode && !source) {
    tsCode = askMultiline('Write your typescript code here:');
  }

  // The native compiler lives in native/, next to the package's govendor/ and types/
  const packageDir = path.join(path.dirname(path.resolve(process.execPath || process.argv[0])), '..');
  const vendorDir = path.join(packageDir, 'govendor');
  const typesDir = path.join(packageDir, 'types');

  const tsCompiler = createVendorTs();
  const checker = createTypeChecker(tsCompiler, resolveTsLibDir);
  const parse = createAstParser(tsCompiler, checker.getCachedSourceFile);
  const typeCheck = args.noTypeCheck ? null : (fileName: string) => checker.typeCheck(fileName, typesDir, args.allowJs);

  run({
    source,
    output,
    scriptMode,
    tsCode,
    parse,
    typeCheck,
    vendorDir,
    target: args.target,
    release: args.release,
    gui: args.gui,
    cover: args.cover,
    profile: args.profile,
    emitGo: args.emitGo,
    emitAndroid: args.emitAndroid,
    androidId: args.androidId,
    androidName: args.androidName,
    androidIcon: args.androidIcon,
    androidConfig: args.androidConfig,
    emitIos: args.emitIos,
    iosId: args.iosId,
    iosName: args.iosName,
    iosIcon: args.iosIcon,
    iosConfig: args.iosConfig,
    capacitor: args.capacitor,
    seaConfig: args.seaConfig,
    skipChecks: args.skipChecks,
    allowJs: args.allowJs
  });
})();
