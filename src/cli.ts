#!/usr/bin/env node

// Node CLI entry point (npm `bin`). Interactive prompts use inquirer here;
// the actual compiler logic lives in the transpilable src/index.ts.

import module from 'node:module';
import { fileURLToPath } from 'node:url';

// V8's on-disk code cache for the compiler's modules (the transpiler and the
// typescript package are megabytes of JS): later runs skip compiling them.
// Enabled before they load, so they're imported dynamically below.
module.enableCompileCache?.();

(async function main() {
  const { run, createProject, addPlatformConfig, installLib, parseCliArgs, usage, checkEnvironment } = await import('./index.js');
  const { VERSION } = await import('./version.js');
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
    const golibgenDir = fileURLToPath(new URL('../golibgen', import.meta.url));
    installLib(args, golibgenDir);
    return;
  }
  const scriptMode = args.script;
  const newCommand = args.newProject;
  const source = args.source;
  const output = args.output;

  if (newCommand) {
    let inquirerModule: any = null;
    const getInquirer = async () => {
      if (!inquirerModule) inquirerModule = (await import('inquirer')).default;
      return inquirerModule;
    };
    if (!args.skipChecks) {
      const warnings = checkEnvironment();
      if (warnings.length > 0) {
        for (const warning of warnings) {
          console.warn(`warning: ${warning}`);
        }
        const inquirer = await getInquirer();
        const { continueAnyway } = await inquirer.prompt([
          {
            type: 'confirm',
            name: 'continueAnyway',
            message: 'Continue creating the project anyway?',
            default: false
          }
        ]);
        if (!continueAnyway) {
          console.log('Project creation cancelled.');
          return;
        }
      }
    }
    let projectName = source;
    if (!projectName) {
      const inquirer = await getInquirer();
      const answer = await inquirer.prompt([
        {
          type: 'input',
          name: 'projectName',
          message: 'Enter Project Name:',
          validate: (input: string) => input.trim() !== ''
        }
      ]);
      projectName = answer.projectName;
    }
    createProject(projectName!.trim(), !args.skipInstall);
    return;
  }

  const questions = [
    {
      type: 'input',
      name: 'path',
      message: 'Enter Path to typescript main file:',
      when: !scriptMode && !source,
      validate: (input: string) => input.trim() !== ''
    },
    {
      type: 'input',
      name: 'output',
      message: 'Enter Output Path:',
      when: !scriptMode && !output && !args.emitGo && !args.emitAndroid && !args.emitIos,
      validate: (input: string) => input.trim() !== ''
    },
    {
      type: 'editor',
      name: 'tsCode',
      message: 'Write your typescript code here:',
      when: scriptMode && !source,
      default: `console.log('Hello, World!');`
    }
  ];
  // inquirer (~70 modules) loads only when a question will be asked: a fully
  // flagged run (scripts, the conformance runner) skips its startup cost
  const answers: Record<string, any> = questions.some((q) => q.when)
    ? await (await import('inquirer')).default.prompt(questions as any)
    : {};

  const sourcePath: string | null = answers.tsCode ? null : (source ?? answers.path ?? null);

  const ts = (await import('typescript')).default as any;
  const { createAstParser } = await import('./parse-ast.js');
  const { createTypeChecker } = await import('./typecheck.js');
  const checker = createTypeChecker(ts);
  const parseAstJson = createAstParser(ts, checker.getCachedSourceFile);
  const typesDir = fileURLToPath(new URL('../types', import.meta.url));
  run({
    source: sourcePath,
    output: output ?? answers.output ?? null,
    scriptMode,
    tsCode: answers.tsCode ?? null,
    parse: parseAstJson,
    typeCheck: args.noTypeCheck ? null : (fileName: string) => checker.typeCheck(fileName, typesDir, args.allowJs),
    vendorDir: fileURLToPath(new URL('../govendor', import.meta.url)),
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
