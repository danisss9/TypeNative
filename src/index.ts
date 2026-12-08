// Core compiler logic — kept free of Node-only dependencies (inquirer, execa,
// fs-extra) so this module transpiles with TypeNative itself.
// Node-only interactive prompting lives in src/cli.ts; the self-hosted entry
// point is src/native/main.ts.

import path from 'node:path';
import * as fs from 'node:fs';
import { platform } from 'node:os';
// TypeNative maps node:child_process to a synchronous Go API whose shape differs
// from Node's; under Node these functions are never called (the CLI wrapper does
// not reach them), so they're accessed through `any` casts for type-checking.
import * as childProcess from 'node:child_process';
import { transpileToNative, normalizeCjsToEsm, TranspileOptions, GENERATED_HEADER } from './transpiler.js';
import { VERSION } from './version.js';
import {
  abiToGoTarget,
  buildAndroidApk,
  buildAndroidApkGradle,
  createAndroidConfigFile,
  emitAndroidProject,
  emitCapacitorAndroidProject,
  resolveAndroidConfig
} from './android.js';
import {
  buildIosOutput,
  createIosConfigFile,
  emitCapacitorIosProject,
  emitIosProject,
  resolveIosConfig,
  sanitizeProductName
} from './ios.js';
import { discoverCapacitorPlugins, extractStaticProtocolSchemes } from './capacitor.js';
import {
  compareGoSemver,
  findGoLibsRoot,
  goLibsWorkspaceDir,
  installGoLibs,
  loadExternalGoMetadata,
  normalizeGoVersion,
  parseGoModRequires
} from './go/libs.js';

// A type error; file is absolute or relative to the working directory, line
// and column are 1-based (0 for errors without a position)
export interface TypeCheckDiagnostic {
  file: string;
  line: number;
  column: number;
  code: number;
  message: string;
}

export interface RunOptions {
  source: string | null;
  output: string | null;
  scriptMode: boolean;
  tsCode: string | null;
  // Parses TypeScript source into the normalized JSON AST
  // (src/parse-ast.ts, backed by npm typescript under Node or vendored TypeScript self-hosted)
  parse: (code: string, tsx: boolean) => any;
  // Type-checks the program rooted at a file (src/typecheck.ts, backed by npm
  // typescript under Node or vendored TypeScript self-hosted); null skips it (--no-typecheck)
  typeCheck: ((fileName: string) => TypeCheckDiagnostic[]) | null;
  // The package's govendor/ directory: third-party Go modules generated
  // programs may import (node:sqlite's driver), see scripts/vendor-go.mjs
  vendorDir: string;
  // --target os/arch: cross-compile (GOOS / GOARCH); null builds for this machine
  target: string | null;
  // --release: strip symbols and file paths (-trimpath -ldflags="-s -w")
  release: boolean;
  // --gui: a windowed app, with no console window on Windows (-H=windowsgui)
  gui: boolean;
  // --cover: build with coverage counters (-cover -covermode=atomic) for go:runtime/coverage
  cover: boolean;
  // --profile: the program writes a CPU profile (runtime/pprof) to
  // $TYPENATIVE_CPUPROFILE (default cpu.pprof) when it exits
  profile: boolean;
  // --emit-go <dir>: write the Go sources and go.mod there instead of building
  emitGo: string | null;
  // --emit-android <dir>: write an Android Studio / Gradle WebView project
  emitAndroid?: string | null;
  // --android-id / --android-name / --android-icon / --android-config
  androidId?: string | null;
  androidName?: string | null;
  androidIcon?: string | null;
  androidConfig?: string | null;
  // --emit-ios <dir>: write an Xcode iOS WebView project
  emitIos?: string | null;
  // --ios-id / --ios-name / --ios-icon / --ios-config
  iosId?: string | null;
  iosName?: string | null;
  iosIcon?: string | null;
  iosConfig?: string | null;
  // --capacitor: opt into Capacitor runtime host (@capacitor/android, @capacitor/ios)
  capacitor?: boolean;
  // --sea-config <file>: node:sea's assets ({ assets: { key: path } }) to
  // embed in the binary (node:sea getAsset / getRawAsset / getAssetAsBlob)
  seaConfig: string | null;
  // --skip-checks: skip Go and Node.js version checks
  skipChecks?: boolean;
  // --allow-js: compile untyped JavaScript modules (no .d.ts) onto dynamic
  // values; JavaScript with declarations compiles without it
  allowJs?: boolean;
}

// --profile: starts a CPU profile before any module initializes and stops
// it on every exit path (see profiled() in the build)
const PROFILE_GO = `${GENERATED_HEADER}

package main

import (
	"os"
	"runtime/pprof"
)

var tnProfileOut *os.File

func init() {
	path := os.Getenv("TYPENATIVE_CPUPROFILE")
	if path == "" {
		path = "cpu.pprof"
	}
	f, err := os.Create(path)
	if err != nil {
		return
	}
	if pprof.StartCPUProfile(f) != nil {
		f.Close()
		return
	}
	tnProfileOut = f
}

func tnProfileStop() {
	if tnProfileOut != nil {
		pprof.StopCPUProfile()
		tnProfileOut.Close()
		tnProfileOut = nil
	}
}

func tnProfileExit(code int) {
	tnProfileStop()
	os.Exit(code)
}
`;

// TS7016: an import with no type declarations (plain JavaScript); --allow-js
// drops it from the type check
const UNTYPED_MODULE = 7016;

// The minimum Go and Node.js toolchains TypeNative needs
const MIN_GO_MAJOR = 1;
const MIN_GO_MINOR = 26;
const MIN_NODE_MAJOR = 26;

// Parsed command line, shared by the Node CLI (src/cli.ts) and the
// self-hosted one (src/native/main.ts)
export interface CliArgs {
  help: boolean;
  version: boolean;
  newProject: boolean;
  addTarget: string | null;
  installLib: boolean;
  installLibs: string[];
  skipChecks: boolean;
  skipInstall: boolean;
  script: boolean;
  noTypeCheck: boolean;
  allowJs: boolean;
  release: boolean;
  gui: boolean;
  cover: boolean;
  profile: boolean;
  source: string | null;
  output: string | null;
  target: string | null;
  emitGo: string | null;
  emitAndroid: string | null;
  androidId: string | null;
  androidName: string | null;
  androidIcon: string | null;
  androidConfig: string | null;
  emitIos: string | null;
  iosId: string | null;
  iosName: string | null;
  iosIcon: string | null;
  iosConfig: string | null;
  capacitor: boolean;
  // --sea-config <file>: node:sea assets to embed
  seaConfig: string | null;
  // '' when the command line is valid
  error: string;
}

export function usage(): string {
  return `Usage: typenative [options] [file.ts]
       typenative add <android|ios> [options]

Compiles a TypeScript program to a native executable (through Go).

Commands:
  add android            Create an android.json configuration file in the current directory
  add ios                Create an ios.json configuration file in the current directory

Options:
  --source <file>        The program's entry file (or pass it as the last argument)
  --output <file>        Where to write the executable (or .apk / .ipa / .app)
  --script               Build and run the program (prompts for code without --source)
  --new                  Create a new TypeNative project (checks Node.js/Go, runs npm install)
  --install-lib [pkg]    Install a third-party Go library and generate its .d.ts types
                         (e.g. github.com/google/uuid or gopkg.in/yaml.v3@v3.0.1; omit to sync)
  --skip-checks          Skip Node.js and Go version checks
  --skip-install         Skip running npm install (for --new)
  --target <os/arch>     Cross-compile, e.g. linux/amd64, linux/arm64, darwin/arm64,
                         windows/amd64, android, android/arm64, ios, ios/arm64
  --release              Smaller binary: drop symbols and file paths
  --gui                  Windowed app: no console window on Windows (ignored elsewhere)
  --cover                Build with coverage counters, for go:runtime/coverage
                         (set GOCOVERDIR to also write a profile at exit)
  --profile              Write a CPU profile at exit, to $TYPENATIVE_CPUPROFILE
                         (default cpu.pprof); read it with go tool pprof
  --emit-go <dir>        Write the generated Go (and go.mod) to <dir> instead of building
  --emit-android <dir>   Write an Android WebView project (Gradle + jniLibs) to <dir>
  --android-id <pkg>     Android application ID (e.g. com.example.myapp)
  --android-name <name>  Android display name shown in the launcher
  --android-icon <png>   Android launcher icon PNG file
  --android-config <f>   Android JSON config (appId, appName, abis, permissions, signing)
  --emit-ios <dir>       Write an iOS WebView Xcode project (Swift + GoRuntime) to <dir>
  --ios-id <bundleId>    iOS bundle identifier (e.g. com.example.myapp)
  --ios-name <name>      iOS display name shown on the home screen
  --ios-icon <png>       iOS app icon PNG file (1024x1024 recommended)
  --ios-config <f>       iOS JSON config (bundleId, appName, deploymentTarget, signing)
  --capacitor            Use Capacitor runtime host (@capacitor/android / @capacitor/ios)
  --sea-config <file>    Embed node:sea assets (a JSON: { "assets": { "key": "path" } })
  --no-typecheck         Skip type-checking
  --allow-js             Compile untyped JavaScript libraries (no .d.ts); slower,
                         since untyped code runs on dynamic values
  -h, --help             Show this help
  -v, --version          Show the TypeNative version

Examples:
  typenative --source main.ts --output bin/app
  typenative main.ts --script
  typenative --install-lib github.com/google/uuid
  typenative --source main.ts --output app-linux --target linux/arm64 --release
  typenative add android
  typenative add ios
  typenative --source app.ts --emit-android ./android-app --android-id com.example.app
  typenative --source app.ts --output app.apk --android-id com.example.app
  typenative --source app.ts --emit-ios ./ios-app --ios-id com.example.app
  typenative --source app.ts --output app.ipa --ios-id com.example.app`;
}

// Parses argv (without the executable and script): --flag value and
// --flag=value; one bare argument is the entry file
export function parseCliArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    help: false,
    version: false,
    newProject: false,
    addTarget: null,
    installLib: false,
    installLibs: [],
    skipChecks: false,
    skipInstall: false,
    script: false,
    noTypeCheck: false,
    allowJs: false,
    release: false,
    gui: false,
    cover: false,
    profile: false,
    source: null,
    output: null,
    target: null,
    emitGo: null,
    emitAndroid: null,
    androidId: null,
    androidName: null,
    androidIcon: null,
    androidConfig: null,
    emitIos: null,
    iosId: null,
    iosName: null,
    iosIcon: null,
    iosConfig: null,
    capacitor: false,
    seaConfig: null,
    error: ''
  };
  let startIdx = 0;
  if (argv.length > 0 && argv[0] === 'add') {
    if (argv.length > 1 && (argv[1] === '-h' || argv[1] === '--help')) {
      args.help = true;
      return args;
    }
    if (argv.length < 2 || argv[1].startsWith('-')) {
      args.error = `add expects a target ('android' or 'ios')`;
      return args;
    }
    const targetName = argv[1].toLowerCase();
    if (targetName !== 'android' && targetName !== 'ios') {
      args.error = `Unknown add target '${argv[1]}' (expected 'android' or 'ios')`;
      return args;
    }
    const addTarget: string | null = targetName;
    args.addTarget = addTarget;
    startIdx = 2;
  }
  for (let i = startIdx; i < argv.length; i++) {
    let arg = argv[i];
    let value: string | null = null;
    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq > 0) {
      value = arg.substring(eq + 1);
      arg = arg.substring(0, eq);
    }
    if (arg === '-h' || arg === '--help') args.help = true;
    else if (arg === '-v' || arg === '--version') args.version = true;
    else if (arg === '--new') args.newProject = true;
    else if (arg === '--install-lib') {
      args.installLib = true;
      if (value !== null) {
        if (value.trim() !== '') args.installLibs.push(value.trim());
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
        i++;
        args.installLibs.push(argv[i]);
      }
    }
    else if (arg === '--skip-checks') args.skipChecks = true;
    else if (arg === '--skip-install') args.skipInstall = true;
    else if (arg === '--script') args.script = true;
    else if (arg === '--no-typecheck') args.noTypeCheck = true;
    else if (arg === '--allow-js') args.allowJs = true;
    else if (arg === '--release') args.release = true;
    else if (arg === '--gui') args.gui = true;
    else if (arg === '--cover') args.cover = true;
    else if (arg === '--profile') args.profile = true;
    else if (arg === '--capacitor') args.capacitor = true;
    else if (
      arg === '--source' ||
      arg === '--output' ||
      arg === '--target' ||
      arg === '--emit-go' ||
      arg === '--emit-android' ||
      arg === '--android-id' ||
      arg === '--android-name' ||
      arg === '--android-icon' ||
      arg === '--android-config' ||
      arg === '--emit-ios' ||
      arg === '--ios-id' ||
      arg === '--ios-name' ||
      arg === '--ios-icon' ||
      arg === '--ios-config' ||
      arg === '--sea-config'
    ) {
      if (value === null) {
        if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
          args.error = `${arg} needs a value`;
          return args;
        }
        i++;
        value = argv[i];
      }
      if (arg === '--source') args.source = value;
      else if (arg === '--output') args.output = value;
      else if (arg === '--target') args.target = value;
      else if (arg === '--emit-go') args.emitGo = value;
      else if (arg === '--emit-android') args.emitAndroid = value;
      else if (arg === '--android-id') args.androidId = value;
      else if (arg === '--android-name') args.androidName = value;
      else if (arg === '--android-icon') args.androidIcon = value;
      else if (arg === '--android-config') args.androidConfig = value;
      else if (arg === '--emit-ios') args.emitIos = value;
      else if (arg === '--ios-id') args.iosId = value;
      else if (arg === '--ios-name') args.iosName = value;
      else if (arg === '--ios-icon') args.iosIcon = value;
      else if (arg === '--ios-config') args.iosConfig = value;
      else args.seaConfig = value;
    } else if (arg.startsWith('-')) {
      args.error = `Unknown option: ${arg}`;
      return args;
    } else if (args.source === null) {
      // (a typed local: the self-hosted build boxes it into the string | null field)
      const entry: string | null = arg;
      args.source = entry;
    } else {
      args.error = `Unexpected argument: ${arg}`;
      return args;
    }
  }
  if (
    args.target !== null &&
    args.target !== 'android' &&
    args.target !== 'ios' &&
    !/^[a-z0-9]+\/[a-z0-9]+$/.test(args.target)
  ) {
    args.error = `--target expects os/arch (like linux/arm64), android, or ios, got '${args.target}'`;
  }
  return args;
}

// This machine's os/arch, as Go names them
function hostTarget(): string {
  const result = runCommand('go', ['env', 'GOHOSTOS', 'GOHOSTARCH']);
  const lines = (result.stdout ?? '').trim().split('\n');
  return lines.length === 2 ? `${lines[0].trim()}/${lines[1].trim()}` : '';
}

const goCheckCache = new Map<string, string>();

// Checks the Go toolchain on the PATH (and a --target against the pairs it
// supports); returns an error message, '' when usable
export function checkGo(target: string | null): string {
  const cacheKey = target ?? '';
  const cached = goCheckCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const version = runCommand('go', ['version']);
  const found = (version.stdout ?? '').match(/go(\d+)\.(\d+)/);
  if (version.status !== 0 || !found) {
    return `TypeNative needs Go ${MIN_GO_MAJOR}.${MIN_GO_MINOR} or newer on the PATH (https://go.dev/dl/)`;
  }
  const major = Number(found[1]);
  const minor = Number(found[2]);
  if (major < MIN_GO_MAJOR || (major === MIN_GO_MAJOR && minor < MIN_GO_MINOR)) {
    return `TypeNative needs Go ${MIN_GO_MAJOR}.${MIN_GO_MINOR} or newer; found go${major}.${minor} (https://go.dev/dl/)`;
  }
  if (target !== null) {
    const checkTarget = target === 'android' ? 'android/arm64' : target === 'ios' ? 'ios/arm64' : target;
    const list = runCommand('go', ['tool', 'dist', 'list']);
    const targets = (list.stdout ?? '').split('\n').map((line: string) => line.trim());
    if (!targets.includes(checkTarget)) {
      return `Go can't build for '${target}' ('go tool dist list' shows the os/arch pairs it supports)`;
    }
  }
  goCheckCache.set(cacheKey, '');
  return '';
}

// Checks Node.js on the PATH; returns an error message, '' when usable
export function checkNode(): string {
  const version = runCommand('node', ['--version']);
  const found = (version.stdout ?? '').match(/v(\d+)\.(\d+)\.(\d+)/);
  if (version.status !== 0 || !found) {
    return `TypeNative needs Node.js ${MIN_NODE_MAJOR} or newer on the PATH (https://nodejs.org/)`;
  }
  const major = Number(found[1]);
  const minor = Number(found[2]);
  const patch = Number(found[3]);
  if (major < MIN_NODE_MAJOR) {
    return `TypeNative needs Node.js ${MIN_NODE_MAJOR} or newer; found v${major}.${minor}.${patch} (https://nodejs.org/)`;
  }
  return '';
}

// Checks both Node.js and Go toolchains; returns warning messages for any missing or outdated runtime
export function checkEnvironment(): string[] {
  const warnings: string[] = [];
  const nodeError = checkNode();
  if (nodeError) warnings.push(nodeError);
  const goError = checkGo(null);
  if (goError) warnings.push(goError);
  return warnings;
}

// A source path as diagnostics and Go line directives show it: relative to
// the working directory when inside it, else absolute; forward slashes
function displayPath(file: string): string {
  const absolute = path.resolve(file);
  const relative = path.relative(process.cwd(), absolute);
  const inside = relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  return (inside ? relative : absolute).split('\\').join('/');
}

// file:line:column: <label>: message (the position Go's own errors use)
function printDiagnostic(file: string, line: number, column: number, label: string, message: string): void {
  const position = line > 0 ? `${displayPath(file)}:${line}:${column}` : displayPath(file);
  console.error(`${file ? position + ': ' : ''}${label}: ${message.split('\n').join('\n    ')}`);
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
  status: number;
}

// Third-party Go modules a generated program imports are copied under
// dist/tnvendor and wired in with `replace` directives in dist/go.mod, so
// builds need no network.
interface GoModule {
  path: string;
  version: string;
  dir: string;
}

// golang.org/x/net's dns/dnsmessage (node:dns record queries), copied from
// GOROOT/src/vendor
function vendorXNet(outDir: string): GoModule {
  const goroot = runCommand('go', ['env', 'GOROOT']).stdout.trim();
  const pkg = path.join('dns', 'dnsmessage');
  const source = path.join(goroot, 'src', 'vendor', 'golang.org', 'x', 'net', pkg);
  const target = path.join(outDir, 'tnvendor', 'x-net', pkg);
  fs.mkdirSync(target, { recursive: true });
  for (const file of fs.readdirSync(source)) {
    if (file.endsWith('.go') && !file.endsWith('_test.go')) {
      fs.writeFileSync(path.join(target, file), fs.readFileSync(path.join(source, file), 'utf-8'));
    }
  }
  fs.writeFileSync(path.join(outDir, 'tnvendor', 'x-net', 'go.mod'), 'module golang.org/x/net\n\ngo 1.23\n');
  return { path: 'golang.org/x/net', version: 'v0.0.0', dir: './tnvendor/x-net' };
}

// node:sqlite's driver, the Brotli codec, fsnotify and their dependencies,
// copied from the package's govendor/ (listed in govendor/manifest.txt); the
// copy is skipped while dist/tnvendor already holds the same version. Returns
// the modules and the Go version their go.mod files declare.
function vendorGoModules(vendorDir: string, outDir: string): { modules: GoModule[]; goVersion: string } {
  const manifest = fs.readFileSync(path.join(vendorDir, 'manifest.txt'), 'utf-8');
  let version = '';
  let goVersion = `${MIN_GO_MAJOR}.${MIN_GO_MINOR}`;
  const modules: GoModule[] = [];
  for (const line of manifest.split('\n')) {
    const parts = line.trim().split(' ');
    if (parts[0] === 'version') version = parts[1];
    if (parts[0] === 'go') goVersion = parts[1];
    if (parts[0] === 'module') {
      modules.push({ path: parts[1], version: parts[2], dir: './tnvendor/' + parts[1] });
    }
  }
  const stamp = path.join(outDir, 'tnvendor', 'govendor.version');
  const current = fs.existsSync(stamp) ? fs.readFileSync(stamp, 'utf-8') : '';
  if (current !== version) {
    for (const mod of modules) {
      const target = path.join(outDir, 'tnvendor', mod.path);
      fs.rmSync(target, { recursive: true, force: true });
      fs.cpSync(path.join(vendorDir, mod.path), target, { recursive: true });
    }
    fs.writeFileSync(stamp, version);
  }
  return { modules: modules, goVersion: goVersion };
}

// Whether generated Go imports a package of a module in govendor/ (node:sqlite's
// driver, zlib's Brotli codec, fs.watch's fsnotify, Intl's golang.org/x/text)
function importsVendoredModule(content: string, vendorDir: string): boolean {
  const manifest = fs.readFileSync(path.join(vendorDir, 'manifest.txt'), 'utf-8');
  for (const line of manifest.split('\n')) {
    const parts = line.trim().split(' ');
    if (parts[0] !== 'module') continue;
    if (content.includes(`"${parts[1]}"`) || content.includes(`"${parts[1]}/`)) return true;
  }
  return false;
}

function writeGoMod(modules: GoModule[], goVersion: string, outDir: string): void {
  let requires = '';
  let replaces = '';
  for (const mod of modules) {
    requires += `\t${mod.path} ${mod.version}\n`;
    if (mod.dir) replaces += `\t${mod.path} => ${mod.dir}\n`;
  }
  let deps = '';
  if (requires !== '') deps += `\nrequire (\n${requires})\n`;
  if (replaces !== '') deps += `\nreplace (\n${replaces})\n`;
  fs.writeFileSync(path.join(outDir, 'go.mod'), `module tnapp\n\ngo ${normalizeGoVersion(goVersion)}\n${deps}`);
}

export function installLib(args: CliArgs, golibgenDir: string): void {
  if (!args.skipChecks) {
    const goError = checkGo(null);
    if (goError) {
      console.error(`error: ${goError}`);
      process.exit(1);
    }
  }
  installGoLibs(args.installLibs, {
    cwd: process.cwd(),
    golibgenDir,
    minGoVersion: `${MIN_GO_MAJOR}.${MIN_GO_MINOR}`,
    runCommand
  });
}

// Run a command and capture its output. Uses Node's spawnSync under Node and a
// Go helper (os/exec) once transpiled — both synchronous, same result shape.
export function runCommand(name: string, args: string[]): CommandResult {
  const result = (childProcess as any).spawnSync(name, args, { encoding: 'utf-8' });
  return {
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    status: result.status ?? 1
  };
}


// Run a command with the parent's stdio, returns the exit code.
export function runInherit(name: string, args: string[] = []): number {
  const result = (childProcess as any).spawnSync(name, args, { stdio: 'inherit' });
  return result.status ?? 1;
}

export function addPlatformConfig(args: CliArgs): void {
  if (args.addTarget === 'android') {
    const result = createAndroidConfigFile({
      appId: args.androidId,
      appName: args.androidName,
      icon: args.androidIcon,
      outputPath: args.output
    });
    if (result.error) {
      console.error(`error: ${result.error}`);
      process.exit(1);
    }
    console.log(`Created ${result.filePath}`);
    console.log(
      `Use it with: typenative --source main.ts --emit-android ./android-app --android-config ${result.filePath}`
    );
    return;
  }
  if (args.addTarget === 'ios') {
    const result = createIosConfigFile({
      bundleId: args.iosId,
      appName: args.iosName,
      icon: args.iosIcon,
      outputPath: args.output
    });
    if (result.error) {
      console.error(`error: ${result.error}`);
      process.exit(1);
    }
    console.log(`Created ${result.filePath}`);
    console.log(
      `Use it with: typenative --source main.ts --emit-ios ./ios-app --ios-config ${result.filePath}`
    );
    return;
  }
  console.error(`error: Unknown add target '${args.addTarget ?? ''}' (expected 'android' or 'ios')`);
  process.exit(2);
}

export function createProject(projectName: string, installDependencies: boolean = true): void {
  fs.mkdirSync(projectName, { recursive: true });

  fs.writeFileSync(
    path.join(projectName, 'main.ts'),
    `// Write your TypeScript code here\nconsole.log('Hello, World!');\n`
  );
  fs.writeFileSync(path.join(projectName, 'tsconfig.json'), getTsConfig());
  fs.writeFileSync(path.join(projectName, 'package.json'), getPackageJson(projectName));
  fs.writeFileSync(path.join(projectName, '.gitignore'), getGitIgnore());
  fs.writeFileSync(path.join(projectName, 'README.md'), getReadMe(projectName));

  console.log(`Project "${projectName}" created successfully!`);

  if (installDependencies) {
    console.log('Installing dependencies...');
    // npm --prefix avoids needing cwd support in the subprocess binding;
    // on Windows npm is a .cmd shim, which Node >=20 refuses to spawn directly without cmd.exe
    const result =
      platform() === 'win32'
        ? runCommand('cmd.exe', ['/c', 'npm', 'install', '--prefix', projectName])
        : runCommand('npm', ['install', '--prefix', projectName]);
    if (result.stdout) console.log(result.stdout.trim());
    if (result.status !== 0) {
      if (result.stderr) console.error(result.stderr.trim());
      console.error(`warning: npm install failed; run 'npm install' inside ${projectName} once Node.js is ready.`);
      process.exit(result.status);
    }
    console.log('Dependencies installed successfully!');
  }
}

// go:embed files are copied next to the Go sources at their paths relative
// to the entry file; this manifest lists the copies for the next build to remove
const EMBED_MANIFEST = '.tnembed';

// A go:embed path from a source file's directory → the pattern relative to
// rootDir (the entry file's directory), or null when nothing matches or it
// leaves rootDir. An `all:` prefix (dotfiles too) is kept.
function resolveEmbedPattern(pattern: string, fromDir: string, rootDir: string): string | null {
  const all = pattern.startsWith('all:');
  const spec = all ? pattern.slice(4) : pattern;
  const rel = path.relative(rootDir, path.resolve(fromDir, spec)).split(path.sep).join('/');
  if (!rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) return null;
  if (embedMatches(rootDir, rel).length === 0) return null;
  return all ? `all:${rel}` : rel;
}

// The paths under rootDir an embed pattern names: itself, or for a glob
// (* ? [...], in the last element) the matching entries of its directory
function embedMatches(rootDir: string, rel: string): string[] {
  const slash = rel.lastIndexOf('/');
  const dir = slash < 0 ? '' : rel.slice(0, slash);
  const base = rel.slice(slash + 1);
  if (!/[*?[]/.test(base)) return fs.existsSync(path.join(rootDir, rel)) ? [rel] : [];
  if (/[*?[]/.test(dir)) return [];
  const glob = globRegExp(base);
  let names: string[] = [];
  try {
    names = fs.readdirSync(path.join(rootDir, dir));
  } catch {
    return [];
  }
  return names.filter((name) => glob.test(name)).map((name) => (dir ? `${dir}/${name}` : name));
}

// Go path.Match syntax for one path element: * ? and [...] ([^...] negates)
function globRegExp(glob: string): RegExp {
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    const close = c === '[' ? glob.indexOf(']', i + 1) : -1;
    if (c === '*') source += '.*';
    else if (c === '?') source += '.';
    else if (close > i) {
      source += `[${glob.slice(i + 1, close)}]`;
      i = close;
    } else source += /[\\^$.|+(){}[\]]/.test(c) ? `\\${c}` : c;
  }
  return new RegExp(`^${source}$`);
}

// Removes the go:embed copies the previous build listed
function removeEmbedCopies(outDir: string): void {
  const manifest = path.join(outDir, EMBED_MANIFEST);
  if (!fs.existsSync(manifest)) return;
  for (const line of fs.readFileSync(manifest, 'utf-8').split('\n')) {
    if (line.trim()) fs.rmSync(path.join(outDir, line.trim()), { recursive: true, force: true });
  }
  fs.rmSync(manifest);
}

// Copies the go:embed files into outDir, where go build resolves the
// directives (embed paths can't leave the package directory)
function copyEmbeds(rootDir: string, patterns: string[], outDir: string): void {
  const copied: string[] = [];
  for (const pattern of patterns) {
    const rel = pattern.startsWith('all:') ? pattern.slice(4) : pattern;
    for (const match of embedMatches(rootDir, rel)) {
      const top = match.split('/')[0];
      if ((top === match && match.endsWith('.go')) || ['go.mod', 'go.sum', 'tnvendor', EMBED_MANIFEST].includes(top)) {
        console.error(`error: can't embed '${match}': the generated Go files use that name`);
        process.exit(1);
      }
      fs.cpSync(path.join(rootDir, match), path.join(outDir, match), { recursive: true });
      if (!copied.includes(top)) copied.push(top);
    }
  }
  if (copied.length > 0) fs.writeFileSync(path.join(outDir, EMBED_MANIFEST), `${copied.join('\n')}\n`);
}

export function run(opts: RunOptions): void {
  const hasAndroidMeta = !!(
    opts.emitAndroid ||
    opts.androidId ||
    opts.androidName ||
    opts.androidIcon ||
    opts.androidConfig
  );
  const isApkOutput = !!opts.output && opts.output.toLowerCase().endsWith('.apk');
  const isAndroidApp =
    !!opts.emitAndroid ||
    isApkOutput ||
    opts.target === 'android' ||
    (opts.target !== null && opts.target.startsWith('android/') && hasAndroidMeta);

  const hasIosMeta = !!(
    opts.emitIos ||
    opts.iosId ||
    opts.iosName ||
    opts.iosIcon ||
    opts.iosConfig
  );
  const isIosOutput =
    !!opts.output &&
    (opts.output.toLowerCase().endsWith('.ipa') || opts.output.toLowerCase().endsWith('.app'));
  const isIosApp =
    !!opts.emitIos ||
    isIosOutput ||
    opts.target === 'ios' ||
    (opts.target !== null && opts.target.startsWith('ios/') && hasIosMeta);

  if (isAndroidApp && isIosApp) {
    console.error('error: cannot combine Android and iOS build options in the same invocation');
    process.exit(1);
  }

  if (!opts.skipChecks) {
    const checkTarget = isAndroidApp && !opts.target ? 'android' : isIosApp && !opts.target ? 'ios' : opts.target;
    const goError = checkGo(checkTarget);
    if (goError) {
      console.error(`error: ${goError}`);
      process.exit(1);
    }
  }
  if (isAndroidApp && opts.scriptMode) {
    console.error('error: --script is not supported for Android apps; use --output <file.apk> or --emit-android <dir>');
    process.exit(1);
  }
  if (isIosApp && opts.scriptMode) {
    console.error('error: --script is not supported for iOS apps; use --output <file.ipa|file.app> or --emit-ios <dir>');
    process.exit(1);
  }
  if (opts.target && opts.scriptMode && opts.target !== hostTarget()) {
    console.error(`error: --script can't run a program built for ${opts.target} on ${hostTarget()}; use --output`);
    process.exit(1);
  }
  const sourcePath: string | null = opts.tsCode ? null : opts.source;
  const androidResolved = isAndroidApp
    ? resolveAndroidConfig({
        appId: opts.androidId ?? null,
        appName: opts.androidName ?? null,
        icon: opts.androidIcon ?? null,
        configPath: opts.androidConfig ?? null,
        target: opts.target,
        sourcePath,
        outputPath: opts.output
      })
    : null;
  if (androidResolved && androidResolved.error) {
    console.error(`error: ${androidResolved.error}`);
    process.exit(1);
  }
  const iosResolved = isIosApp
    ? resolveIosConfig({
        bundleId: opts.iosId ?? null,
        appName: opts.iosName ?? null,
        icon: opts.iosIcon ?? null,
        configPath: opts.iosConfig ?? null,
        target: opts.target,
        sourcePath,
        outputPath: opts.output
      })
    : null;
  if (iosResolved && iosResolved.error) {
    console.error(`error: ${iosResolved.error}`);
    process.exit(1);
  }
  const tsCode: string = opts.tsCode ? opts.tsCode : fs.readFileSync(sourcePath!, 'utf-8');

  fs.mkdirSync('dist', { recursive: true });
  // Code typed into the prompt is saved as dist/script.ts, so it is
  // type-checked and errors point at a real file
  const entryPath = sourcePath ?? 'dist/script.ts';
  if (!sourcePath) fs.writeFileSync(entryPath, tsCode);

  if (opts.typeCheck) {
    const typeErrors = opts.typeCheck(entryPath);
    if (typeErrors.length > 0) {
      for (const d of typeErrors) printDiagnostic(d.file, d.line, d.column, `error TS${d.code}`, d.message);
      if (!opts.allowJs && typeErrors.some((d) => d.code === UNTYPED_MODULE)) {
        console.error('\nplain JavaScript modules without a .d.ts need --allow-js (they compile to slower, untyped code)');
      }
      if (typeErrors.some((d) => d.code === 2307 && d.message.includes("'go:"))) {
        console.error('\nhint: install third-party Go libraries with: typenative --install-lib <module-or-package>');
      }
      console.error(`\n${plural(typeErrors.length, 'type error')} (--no-typecheck skips the check)`);
      process.exit(1);
    }
  }

  const sourceDir = sourcePath ? path.dirname(path.resolve(sourcePath)) : null;
  const goLibsRoot = findGoLibsRoot(sourceDir ?? process.cwd());
  const goExternalLibs = goLibsRoot ? loadExternalGoMetadata(goLibsRoot) : {};
  const externalPkgPaths = Object.keys(goExternalLibs);
  // Node's platform names are GOOS names, except win32; OS-specific runtime
  // helpers follow the --target
  const goos: string = platform() === 'win32' ? 'windows' : platform();
  // (typed locals: the self-hosted build boxes them into the optional fields)
  const goFile: string = displayPath(path.join(opts.emitGo ?? 'dist', 'code.go'));
  const targetOs: string = isAndroidApp
    ? 'android'
    : isIosApp
      ? 'ios'
      : opts.target
        ? opts.target.split('/')[0]
        : goos;
  const transpileOptions: TranspileOptions = {
    parse: opts.parse,
    tsx: !!sourcePath && sourcePath.endsWith('.tsx'),
    fileName: displayPath(entryPath),
    goFile: goFile,
    goos: targetOs,
    cwd: process.cwd().split('\\').join('/'),
    goExternalLibs: externalPkgPaths.length > 0 ? goExternalLibs : undefined
  };
  // Untyped JavaScript (no .d.ts) imported without --allow-js, and the
  // untyped JavaScript files compiled with it (each gets a warning)
  const blockedJs: { specifier: string; file: string }[] = [];
  const compiledJs: string[] = [];
  // Whether an untyped JavaScript file may be compiled (records it either way)
  const admitUntypedJs = (specifier: string, file: string): boolean => {
    const shown = displayPath(file);
    if (!opts.allowJs) {
      if (!blockedJs.some((b) => b.file === shown)) blockedJs.push({ specifier, file: shown });
      return false;
    }
    if (!compiledJs.includes(shown)) compiledJs.push(shown);
    return true;
  };
  if (sourceDir) {
    transpileOptions.readFile = (specifier: string, fromDir: string | null) => {
      const baseDir = fromDir ?? sourceDir;

      // Relative or absolute path → resolve from baseDir
      if (specifier.startsWith('.') || specifier.startsWith('/')) {
        // ES convention: ./x.js may refer to x.ts
        const tsSpecifier = specifier.endsWith('.js')
          ? specifier.replace(/\.js$/, '.ts')
          : specifier;
        const tsxSpecifier = specifier.endsWith('.js')
          ? specifier.replace(/\.js$/, '.tsx')
          : specifier + '.tsx';
        for (const candidate of [tsSpecifier + '.ts', tsxSpecifier, tsSpecifier, specifier]) {
          const fullPath = path.resolve(baseDir, candidate);
          let content: string;
          try {
            content = fs.readFileSync(fullPath, 'utf-8');
          } catch {
            continue;
          }
          if (isJsFile(fullPath) && !hasSiblingDeclarations(fullPath) && !admitUntypedJs(specifier, fullPath)) return null;
          return {
            content,
            dir: path.dirname(fullPath),
            tsx: fullPath.endsWith('.tsx'),
            path: displayPath(fullPath)
          };
        }
        return null;
      }

      // npm package — walk up from baseDir looking for node_modules/<name>
      const resolved = resolveNpmPackage(baseDir, specifier);
      if (!resolved) return null;
      let content = resolved.content;
      const dir = resolved.dir;
      if (isJsFile(resolved.path)) {
        const declared =
          resolved.declaresTypes ||
          hasSiblingDeclarations(resolved.path) ||
          hasAmbientModuleDeclaration(specifier, sourceDir) ||
          hasTypesPackage(baseDir, specifier);
        if (!declared && !admitUntypedJs(specifier, resolved.path)) return null;
      }
      // Normalize CommonJS to ES module syntax
      if (
        !content.includes('export ') &&
        (content.includes('module.exports') || content.includes('exports.'))
      ) {
        content = normalizeCjsToEsm(content);
      }
      // Inject types from a local ambient .d.ts if available
      const typed = tryInjectDtsTypes(content, specifier, sourceDir);
      if (typed) content = typed;
      return { content, dir, path: displayPath(resolved.path) };
    };
    transpileOptions.resolveEmbed = (pattern: string, fromDir: string | null) =>
      resolveEmbedPattern(pattern, fromDir ?? sourceDir, sourceDir);
  }
  if (opts.seaConfig) {
    // The config is relative to the working directory, or to the entry file's
    // (the parallel runner runs probes from their own temp cwd)
    let configFile = opts.seaConfig;
    if (!path.isAbsolute(configFile) && !fs.existsSync(configFile) && sourcePath) {
      const besideEntry = path.resolve(path.dirname(path.resolve(sourcePath)), configFile);
      if (fs.existsSync(besideEntry)) configFile = besideEntry;
    }
    const configDir = path.dirname(path.resolve(configFile));
    let config: { assets?: Record<string, string> };
    try {
      config = JSON.parse(fs.readFileSync(configFile, 'utf-8'));
    } catch (err) {
      console.error(`error: --sea-config ${configFile} is not readable JSON: ${(err as Error).message}`);
      process.exit(1);
    }
    const seaAssets: Record<string, string> = {};
    for (const [key, assetPath] of Object.entries(config.assets ?? {})) {
      try {
        seaAssets[key] = fs.readFileSync(path.resolve(configDir, assetPath)).toString('base64');
      } catch (err) {
        console.error(`error: --sea-config's asset ${key} (${assetPath}) is not readable: ${(err as Error).message}`);
        process.exit(1);
      }
    }
    transpileOptions.seaAssets = seaAssets;
  }
  const transpileResult = transpileToNative(tsCode, transpileOptions);
  if (blockedJs.length > 0) {
    for (const b of blockedJs) {
      console.error(
        `error: '${b.specifier}' resolves to plain JavaScript (${b.file}) with no type declarations; ` +
          'pass --allow-js to compile it (untyped JavaScript runs on dynamic values and is slower than TypeScript)'
      );
    }
    process.exit(1);
  }
  for (const file of compiledJs) {
    console.warn(
      `warning: compiling untyped JavaScript ${file} (--allow-js): it runs on dynamic values and is slower ` +
        'than TypeScript; add a .d.ts or use a TypeScript source for full speed'
    );
  }
  if (transpileResult.diagnostics.length > 0) {
    for (const d of transpileResult.diagnostics) printDiagnostic(d.file, d.line, d.column, 'error', d.message);
    console.error(`\n${plural(transpileResult.diagnostics.length, 'error')}: TypeNative can't compile this yet`);
    process.exit(1);
  }

  // --emit-go writes to its own directory; builds happen in dist/
  const outDir = opts.emitGo ?? 'dist';
  fs.mkdirSync(outDir, { recursive: true });
  if (opts.emitGo && fs.existsSync(path.join(outDir, 'go.mod'))) {
    const existingMod = fs.readFileSync(path.join(outDir, 'go.mod'), 'utf-8');
    if (!existingMod.startsWith('module tnapp')) {
      console.error(`error: ${outDir}/go.mod belongs to another Go module; --emit-go needs a directory of its own`);
      process.exit(1);
    }
  }

  // Clean up stale Go files from previous runs before writing new ones (in an
  // --emit-go directory, only files TypeNative generated)
  removeEmbedCopies(outDir);
  for (const existing of fs.readdirSync(outDir)) {
    const file = path.join(outDir, existing);
    if (existing === 'go.mod' || existing === 'go.sum') fs.rmSync(file);
    else if (existing.endsWith('.go') && (!opts.emitGo || fs.readFileSync(file, 'utf-8').startsWith(GENERATED_HEADER)))
      fs.rmSync(file);
  }
  // --profile: every exit path (process.exit, the end of the event loop)
  // stops the profile first, so os.Exit goes through tnProfileExit
  // (and a main that returns stops it too)
  const profiled = (content: string): string => (opts.profile ? content.replace(/\bos\.Exit\(/g, 'tnProfileExit(') : content);
  const mainGo = opts.profile
    ? transpileResult.main.replace(/^func main\(\) \{$/m, 'func main() {\n\tdefer tnProfileStop()')
    : transpileResult.main;
  fs.writeFileSync(path.join(outDir, 'code.go'), profiled(mainGo));

  const goFiles: string[] = ['code.go'];
  for (const [filename, content] of transpileResult.files) {
    fs.writeFileSync(path.join(outDir, filename), profiled(content));
    goFiles.push(filename);
  }
  if (opts.profile) {
    fs.writeFileSync(path.join(outDir, 'tn_profile.go'), PROFILE_GO);
    goFiles.push('tn_profile.go');
  }
  if (sourceDir) copyEmbeds(sourceDir, transpileResult.embeds, outDir);

  // Third-party Go modules the program imports (govendor + user-installed Go libs)
  const generated: string[] = [transpileResult.main];
  for (const content of transpileResult.files.values()) generated.push(content);
  const modules: GoModule[] = [];
  let goVersion = `${MIN_GO_MAJOR}.${MIN_GO_MINOR}`;
  const xNetImport = /^import (\w+ )?"golang\.org\/x\/net\//m;
  if (generated.some((content) => importsVendoredModule(content, opts.vendorDir))) {
    const vendored = vendorGoModules(opts.vendorDir, outDir);
    for (const mod of vendored.modules) modules.push(mod);
    goVersion = vendored.goVersion;
  }
  // The GOROOT copy of dns/dnsmessage is the fallback for a manifest that
  // doesn't vendor golang.org/x/net itself
  if (generated.some((content) => xNetImport.test(content)) && !modules.some((mod) => mod.path === 'golang.org/x/net')) {
    modules.push(vendorXNet(outDir));
  }
  const usesExternalGoLib =
    goLibsRoot !== null &&
    externalPkgPaths.length > 0 &&
    generated.some((content) => externalPkgPaths.some((p) => content.includes(`"${p}"`)));
  if (usesExternalGoLib && goLibsRoot !== null) {
    const wsDir = goLibsWorkspaceDir(goLibsRoot);
    const parsedExt = parseGoModRequires(path.join(wsDir, 'go.mod'));
    if (parsedExt.goVersion && compareGoSemver(parsedExt.goVersion, goVersion) > 0) {
      goVersion = parsedExt.goVersion;
    }
    for (const ext of parsedExt.modules) {
      let existingIdx = -1;
      for (let i = 0; i < modules.length; i++) {
        if (modules[i].path === ext.path) {
          existingIdx = i;
          break;
        }
      }
      if (existingIdx < 0) {
        modules.push({ path: ext.path, version: ext.version, dir: '' });
      } else if (compareGoSemver(ext.version, modules[existingIdx].version) > 0) {
        // User library needs a newer version than govendor: use module cache + go.sum
        modules[existingIdx] = { path: ext.path, version: ext.version, dir: '' };
      }
    }
    const extGoSum = path.join(wsDir, 'go.sum');
    if (fs.existsSync(extGoSum)) {
      fs.copyFileSync(extGoSum, path.join(outDir, 'go.sum'));
    }
  }
  writeGoMod(modules, goVersion, outDir);

  if (opts.emitGo) {
    console.log(`Wrote the Go sources to ${outDir} (build them with: go build -C ${outDir})`);
    return;
  }

  if (isAndroidApp && androidResolved) {
    const androidCfg = androidResolved.config;
    const abiBinaries = new Map<string, string>();
    const prevGoos = process.env.GOOS;
    const prevGoarch = process.env.GOARCH;
    const prevCgo = process.env.CGO_ENABLED;
    const prevGoarm = process.env.GOARM;

    for (const abi of androidCfg.abis) {
      const target = abiToGoTarget(abi)!;
      // Use GOOS=linux with CGO_ENABLED=0 so all 4 Android ABIs (arm64-v8a,
      // armeabi-v7a, x86_64, x86) link statically without an Android NDK.
      // TypeNative already selected nodeWebviewOS@android during transpilation.
      process.env.GOOS = 'linux';
      process.env.GOARCH = target.goarch;
      process.env.CGO_ENABLED = '0';
      if (target.goarm) process.env.GOARM = target.goarm;
      else delete process.env.GOARM;

      const relOut = path.join('android-bin', abi, 'libtnapp.so');
      fs.mkdirSync(path.join('dist', 'android-bin', abi), { recursive: true });
      const buildArgs: string[] = ['build', '-C', 'dist', '-o', relOut];
      if (opts.release || modules.length > 0) buildArgs.push('-trimpath');
      const ldflags: string[] = [];
      if (opts.release) ldflags.push('-s', '-w');
      if (ldflags.length > 0) buildArgs.push(`-ldflags=${ldflags.join(' ')}`);
      if (opts.cover) buildArgs.push('-cover', '-covermode=atomic');
      for (const file of goFiles) buildArgs.push(file);

      const buildResult = runCommand('go', buildArgs);
      if (buildResult.status !== 0) {
        console.error(`go build failed for Android ABI ${abi}:`);
        if (buildResult.stderr) console.error(buildResult.stderr.trim());
        process.exit(1);
      }
      abiBinaries.set(abi, path.join('dist', relOut));
    }

    if (prevGoos === undefined) delete process.env.GOOS;
    else process.env.GOOS = prevGoos;
    if (prevGoarch === undefined) delete process.env.GOARCH;
    else process.env.GOARCH = prevGoarch;
    if (prevCgo === undefined) delete process.env.CGO_ENABLED;
    else process.env.CGO_ENABLED = prevCgo;
    if (prevGoarm === undefined) delete process.env.GOARM;
    else process.env.GOARM = prevGoarm;

    const capAndroid = discoverCapacitorPlugins(sourceDir ?? process.cwd());
    const hasAndroidPlugins =
      capAndroid.capacitorPlugins.length > 0 || capAndroid.cordovaPlugins.length > 0;
    const useCapacitorAndroid =
      !!opts.capacitor ||
      androidCfg.capacitor === true ||
      (androidCfg.capacitor !== false && hasAndroidPlugins);

    if (useCapacitorAndroid) {
      for (const w of capAndroid.warnings) {
        console.warn(`warning: ${w}`);
      }
      if (!capAndroid.capacitorAndroidDir) {
        console.error(
          'error: Capacitor Android runtime (@capacitor/android) not found in node_modules. ' +
            'Install it with: npm install @capacitor/core @capacitor/android'
        );
        process.exit(1);
      }
    }

    if (opts.emitAndroid) {
      if (useCapacitorAndroid) {
        emitCapacitorAndroidProject(opts.emitAndroid, androidCfg, abiBinaries, capAndroid);
        console.log(
          `Created Capacitor Android project at: ${opts.emitAndroid} ` +
            `(${capAndroid.capacitorPlugins.length} Capacitor plugin(s), ${capAndroid.cordovaPlugins.length} Cordova plugin(s); ` +
            `open in Android Studio or build with: gradle -p ${opts.emitAndroid} assembleDebug)`
        );
      } else {
        emitAndroidProject(opts.emitAndroid, androidCfg, abiBinaries);
        console.log(
          `Created Android project at: ${opts.emitAndroid} (open in Android Studio or build with: gradle -p ${opts.emitAndroid} assembleDebug)`
        );
      }
    }
    if (opts.output) {
      const stageDir = path.join('dist', 'android');
      fs.rmSync(stageDir, { recursive: true, force: true });
      let apkError = '';
      if (useCapacitorAndroid) {
        emitCapacitorAndroidProject(stageDir, androidCfg, abiBinaries, capAndroid);
        apkError = buildAndroidApkGradle(stageDir, opts.output, androidCfg, opts.release, runCommand);
      } else {
        emitAndroidProject(stageDir, androidCfg, abiBinaries);
        apkError = buildAndroidApk(stageDir, opts.output, androidCfg, runCommand);
      }
      if (apkError) {
        console.error(`error: ${apkError}`);
        process.exit(1);
      }
      console.log(`Created Android APK at: ${opts.output}`);
    }
    return;
  }

  if (isIosApp && iosResolved) {
    const iosCfg = iosResolved.config;
    const productName = sanitizeProductName(iosCfg.appName);
    const capIos = discoverCapacitorPlugins(sourceDir ?? process.cwd());
    const hasIosPlugins = capIos.capacitorPlugins.length > 0 || capIos.cordovaPlugins.length > 0;
    const useCapacitorIos =
      !!opts.capacitor ||
      iosCfg.capacitor === true ||
      (iosCfg.capacitor !== false && hasIosPlugins);

    if (useCapacitorIos) {
      for (const w of capIos.warnings) {
        console.warn(`warning: ${w}`);
      }
      if (!capIos.capacitorIosDir) {
        console.error(
          'error: Capacitor iOS runtime (@capacitor/ios) not found in node_modules. ' +
            'Install it with: npm install @capacitor/core @capacitor/ios'
        );
        process.exit(1);
      }
    }
    const staticProtocols = useCapacitorIos ? extractStaticProtocolSchemes(tsCode) : [];

    if (opts.emitIos) {
      if (useCapacitorIos) {
        const res = emitCapacitorIosProject(
          opts.emitIos,
          iosCfg,
          outDir,
          goFiles,
          opts.release,
          capIos,
          staticProtocols
        );
        const depNote = res.usedCocoaPods
          ? `run 'pod install' in ${opts.emitIos} then open ${path.join(opts.emitIos, `${productName}.xcworkspace`)}`
          : `open ${path.join(opts.emitIos, `${productName}.xcodeproj`)} in Xcode`;
        console.log(
          `Created Capacitor iOS Xcode project at: ${opts.emitIos} ` +
            `(${capIos.capacitorPlugins.length} Capacitor plugin(s), ${capIos.cordovaPlugins.length} Cordova plugin(s); ${depNote})`
        );
      } else {
        emitIosProject(opts.emitIos, iosCfg, outDir, goFiles, opts.release);
        console.log(
          `Created iOS Xcode project at: ${opts.emitIos} (open ${path.join(opts.emitIos, `${productName}.xcodeproj`)} in Xcode)`
        );
      }
    }
    if (opts.output) {
      const stageDir = path.join('dist', 'ios');
      fs.rmSync(stageDir, { recursive: true, force: true });
      if (useCapacitorIos) {
        emitCapacitorIosProject(stageDir, iosCfg, outDir, goFiles, opts.release, capIos, staticProtocols);
      } else {
        emitIosProject(stageDir, iosCfg, outDir, goFiles, opts.release);
      }
      const iosError = buildIosOutput(stageDir, opts.output, iosCfg, opts.release, runCommand);
      if (iosError) {
        console.error(`error: ${iosError}`);
        process.exit(1);
      }
      const kind = opts.output.toLowerCase().endsWith('.ipa') ? 'IPA' : 'app bundle';
      console.log(`Created iOS ${kind} at: ${opts.output}`);
    }
    return;
  }

  // GOOS / GOARCH for --target: set on this process, which go build inherits
  // (--script only runs host builds, so the program never sees them changed).
  // Save and restore so persistent workers don't leak target env across jobs.
  const prevGoos = process.env.GOOS;
  const prevGoarch = process.env.GOARCH;
  const prevCgo = process.env.CGO_ENABLED;
  if (opts.target) {
    const pair = opts.target.split('/');
    if (pair[0] === 'android' && prevCgo !== '1') {
      // Static pure-Go Linux ELF matching --emit-android / APK (no NDK needed)
      process.env.GOOS = 'linux';
      process.env.CGO_ENABLED = '0';
    } else {
      process.env.GOOS = pair[0];
    }
    process.env.GOARCH = pair[1];
  }
  const exeName = targetOs === 'windows' ? 'native.exe' : 'native';
  const exePath = `dist/${exeName}`;
  const buildArgs: string[] = ['build', '-C', 'dist', '-o', exeName];
  // -trimpath gives path-independent cache keys: the vendored packages (sqlite
  // is ~5 MB of Go) compile once, not again for every project directory
  if (opts.release || modules.length > 0) buildArgs.push('-trimpath');
  // One value: go build keeps only the last -ldflags
  const ldflags: string[] = [];
  if (opts.release) ldflags.push('-s', '-w');
  if (opts.gui && targetOs === 'windows') ldflags.push('-H=windowsgui');
  if (ldflags.length > 0) buildArgs.push(`-ldflags=${ldflags.join(' ')}`);
  // atomic counters: coverage.ClearCounters refuses the default 'set' mode
  if (opts.cover) buildArgs.push('-cover', '-covermode=atomic');
  for (const file of goFiles) buildArgs.push(file);
  let buildResult: CommandResult;
  try {
    buildResult = runCommand('go', buildArgs);
  } finally {
    if (opts.target) {
      if (prevGoos === undefined) delete process.env.GOOS;
      else process.env.GOOS = prevGoos;
      if (prevGoarch === undefined) delete process.env.GOARCH;
      else process.env.GOARCH = prevGoarch;
      if (prevCgo === undefined) delete process.env.CGO_ENABLED;
      else process.env.CGO_ENABLED = prevCgo;
    }
  }
  if (buildResult.status !== 0) {
    // Positions in .ts files come from line directives in the generated Go
    console.error('go build failed:');
    if (buildResult.stderr) console.error(buildResult.stderr.trim());
    process.exit(1);
  }

  if (opts.scriptMode) {
    process.exit(runInherit(exePath));
  } else if (opts.output) {
    fs.copyFileSync(exePath, opts.output);
    console.log(`Created native executable at: ${opts.output}`);
  }
}

// .js / .mjs / .cjs: JavaScript, which compiles onto dynamic values unless
// type declarations describe it (see hasSiblingDeclarations and friends)
function isJsFile(file: string): boolean {
  return file.endsWith('.js') || file.endsWith('.mjs') || file.endsWith('.cjs');
}

// x.js → x.d.ts, x.mjs → x.d.mts, x.cjs → x.d.cts (as TypeScript looks them up)
function hasSiblingDeclarations(jsFile: string): boolean {
  let dts = '';
  if (jsFile.endsWith('.mjs')) dts = jsFile.slice(0, -4) + '.d.mts';
  else if (jsFile.endsWith('.cjs')) dts = jsFile.slice(0, -4) + '.d.cts';
  else dts = jsFile.slice(0, -3) + '.d.ts';
  return fs.existsSync(dts);
}

// The body of a local ambient `declare module 'name' { ... }` in a .d.ts
// beside the entry file, or null
function findAmbientModuleBody(moduleName: string, searchDir: string | null): string | null {
  if (!searchDir) return null;
  try {
    const escaped = moduleName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const declaration = new RegExp(`declare module ['"]${escaped}['"][^{]*\\{([\\s\\S]*?)\\}`);
    for (const file of fs.readdirSync(searchDir)) {
      if (!file.endsWith('.d.ts')) continue;
      const match = fs.readFileSync(path.join(searchDir, file), 'utf-8').match(declaration);
      if (match) return match[1];
    }
  } catch {
    /* unreadable directory: no declarations */
  }
  return null;
}

function hasAmbientModuleDeclaration(moduleName: string, searchDir: string | null): boolean {
  return findAmbientModuleBody(moduleName, searchDir) !== null;
}

// node_modules/@types/<name> (@scope/pkg → @types/scope__pkg), walking up
// from fromDir as resolveNpmPackage does
function hasTypesPackage(fromDir: string, specifier: string): boolean {
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') && parts.length > 1 ? `${parts[0].slice(1)}__${parts[1]}` : parts[0];
  let searchDir = fromDir;
  while (true) {
    if (fs.existsSync(path.join(searchDir, 'node_modules', '@types', name, 'package.json'))) return true;
    const parent = path.dirname(searchDir);
    if (parent === searchDir) return false;
    searchDir = parent;
  }
}

// The file a package.json "exports" maps "." to: a string, or the import /
// require / default condition (nested conditions included); null otherwise
function exportsEntry(exportsField: any): string | null {
  if (typeof exportsField === 'string') return exportsField;
  if (!exportsField || typeof exportsField !== 'object' || Array.isArray(exportsField)) return null;
  const keys = Object.keys(exportsField);
  if (keys.length > 0 && keys[0].startsWith('.')) return exportsEntry(exportsField['.']);
  for (const condition of ['import', 'require', 'node', 'default']) {
    if (condition in exportsField) {
      const entry = exportsEntry(exportsField[condition]);
      if (entry) return entry;
    }
  }
  return null;
}

function tryInjectDtsTypes(
  jsContent: string,
  packageName: string,
  searchDir: string | null
): string | null {
  // Look for *.d.ts files in searchDir that declare the module
  const dtsBody = findAmbientModuleBody(packageName, searchDir);
  if (!dtsBody) return null;

  // Extract typed function signatures from the .d.ts module body
  const signatures = new Map<string, { params: string; returnType: string }>();
  const sigRegex = /export function (\w+)\(([^)]*)\)\s*:\s*([^\n;]+)/g;
  for (const m of dtsBody.matchAll(sigRegex)) {
    signatures.set(m[1], { params: m[2].trim(), returnType: m[3].trim() });
  }
  if (signatures.size === 0) return null;

  // Replace untyped signatures in the normalized JS with typed ones from .d.ts
  return jsContent.replace(/export function (\w+)\s*\(([^)]*)\)/g, (match, name) => {
    const sig = signatures.get(name);
    if (!sig) return match;
    return `export function ${name}(${sig.params}): ${sig.returnType}`;
  });
}

function resolveNpmPackage(
  fromDir: string,
  packageName: string
): { content: string; dir: string; path: string; declaresTypes: boolean } | null {
  // Walk up the directory tree looking for node_modules/<packageName>
  let searchDir = fromDir;
  while (true) {
    const pkgDir = path.join(searchDir, 'node_modules', packageName);
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    try {
      const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'));

      // Build candidate entry points: TypeScript preferred, JavaScript as fallback
      const tsCandidates: string[] = [];
      const jsCandidates: string[] = [];
      const exported = exportsEntry(pkgJson.exports);
      const entries: (string | null | undefined)[] = [pkgJson.source, pkgJson.main, pkgJson.module, exported];
      for (const entry of entries) {
        if (typeof entry !== 'string' || entry === '') continue;
        if (entry.endsWith('.ts')) tsCandidates.push(entry);
        else if (entry.endsWith('.js')) {
          tsCandidates.push(entry.replace(/\.js$/, '.ts'));
          jsCandidates.push(entry);
        } else if (entry.endsWith('.mjs') || entry.endsWith('.cjs')) jsCandidates.push(entry);
      }
      tsCandidates.push('index.ts', 'src/index.ts');
      jsCandidates.push('index.js', 'src/index.js');
      const candidates = [...tsCandidates, ...jsCandidates];
      // The package describes its JavaScript: "types" / "typings", or a types
      // condition in "exports"
      const declaresTypes =
        !!pkgJson.types || !!pkgJson.typings || JSON.stringify(pkgJson.exports ?? null).includes('"types"');

      for (const candidate of candidates) {
        const fullPath = path.resolve(pkgDir, candidate);
        try {
          return { content: fs.readFileSync(fullPath, 'utf-8'), dir: path.dirname(fullPath), path: fullPath, declaresTypes };
        } catch {
          /* try next candidate */
        }
      }
    } catch {
      /* no package.json here, keep walking up */
    }

    const parent = path.dirname(searchDir);
    if (parent === searchDir) break; // filesystem root
    searchDir = parent;
  }
  return null;
}

function getPackageJson(projectName: string): string {
  const exeName = platform() === 'win32' ? `${projectName}.exe` : projectName;
  const pckg = {
    name: projectName,
    version: '1.0.0',
    scripts: {
      execute: 'npx typenative --source main.ts --script',
      build: `npx typenative --source main.ts --output bin/${exeName}`
    },
    devDependencies: {
      typenative: `^${VERSION}`
    }
  };
  return JSON.stringify(pckg, null, 2);
}

function getTsConfig(): string {
  const tsConfig = {
    include: ['**/*.ts'],
    compilerOptions: {
      target: 'es2025',
      useDefineForClassFields: false,
      lib: [],
      types: ['typenative', 'typenative/go', 'typenative/npm'],
      rootDir: '.',
      strict: true,
      noImplicitAny: true,
      allowSyntheticDefaultImports: true,
      skipLibCheck: true
    }
  };
  return JSON.stringify(tsConfig, null, 2);
}

function getGitIgnore(): string {
  return `# TypeNative generated files
node_modules/
dist/
bin/
`;
}

function getReadMe(projectName: string): string {
  const exeName = platform() === 'win32' ? `${projectName}.exe` : projectName;
  return `# ${projectName}

This project was created using TypeNative, a tool to transpile TypeScript code to native Go code.

## How to Run

You can write your TypeScript code in the \`main.ts\` file. The code will be transpiled to Go and compiled into a native executable.
You can also run the code directly in script mode using \`npm run execute\`.

## How to Build

1. Install dependencies: \`npm install\` (if not done already)
2. Build the project: \`npm run build\`
3. Run the executable: \`./bin/${exeName}\`
`;
}
