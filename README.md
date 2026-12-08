# TypeNative

[TypeNative](https://typenative.dev) is a TypeScript-to-Go transpiler, it turns TypeScript into Go code and compiles it to a single-file native executable, no Node.js runtime, no bundler, just a binary. Write TypeScript, ship native binaries.

```ts
// hello.ts
console.log('Hello, native world!');
```

```sh
npx typenative --source hello.ts --script
# Hello, native world!
```

> Early development: the supported language subset grows with every release. See [conformance.md](conformance.md) for exactly what transpiles today.

---

## Contents

- [Why use TypeNative](#why-use-typenative)
- [Requirements](#requirements)
- [Install](#install)
- [Quick start](#quick-start)
- [CLI reference](#cli-reference)
- [Writing TypeNative-compatible TypeScript](#writing-typenative-compatible-typescript)
- [Examples](#examples)
- [Desktop, Android and iOS GUI apps](#desktop-android-and-ios-gui-apps)
- [How it works](#how-it-works)
- [Testing and conformance](#testing-and-conformance)
- [Self-hosted native compiler](#self-hosted-native-compiler)
- [License](#license)

## Why use TypeNative

- **Ship one file.** The output is a single self-contained executable: no Node.js install, no `node_modules`, no bundler. Copy it to a server and run it, or cross-compile for Linux, macOS and Windows from any OS with `--target`.
- **Start instantly.** There is no runtime to boot and no JIT to warm up: a hello world starts in ~5 ms vs ~58 ms under Node, which matters for CLI tools that run often.
- **Run faster.** Code is compiled ahead of time to machine code through Go. CPU-bound work like recursive `fib(35)` runs ~2x faster than Node, and hashing a directory tree of files runs ~3x faster.
- **Keep your TypeScript.** Same syntax, same types, and Node's own APIs (`node:fs`, `node:http`, `node:crypto`, …) with Node's signatures. The [examples](examples/) run unchanged under both `node` and TypeNative.
- **Build GUI apps for desktop, Android and iOS.** One `@webviewjs/webview` source compiles to a windowed desktop app (`--gui`), an Android app (a Gradle project with `--emit-android`, or a signed `.apk` with `--output app.apk`) or an iOS app (an Xcode project with `--emit-ios`, or a `.app` / `.ipa` with `--output`). No Android NDK, and the Xcode project can be generated from Windows or Linux.
- **Reach into Go.** Import any Go standard library package directly (`import { Println } from 'go:fmt'`), or install third-party pure-Go libraries with `--install-lib` and get automatic `.d.ts` type definitions.
- **Know what works.** Type errors and unsupported syntax are reported against your `.ts` lines before anything builds, and every supported feature is backed by a runnable probe in [conformance.md](conformance.md).

Numbers are medians from the [examples/](examples/) benchmarks (Windows 11, Ryzen 5 7600, Node 26, Go 1.27); each example's README has the full methodology. TypeNative compiles a subset of TypeScript, so it fits best for CLIs, servers and tools where you control the code, rather than for running arbitrary existing npm projects.

## Requirements

- [Node.js v26](https://nodejs.org/en) or newer.
- [Go 1.26](https://go.dev/doc/install) or newer
- Android only, to build an `.apk` directly: JDK 11+ and the Android SDK (`ANDROID_HOME` or `ANDROID_SDK_ROOT`, with a platform and build-tools). Emitting a Gradle project with `--emit-android` needs only Go.
- iOS only, to build a `.app` or `.ipa` directly: macOS with Xcode and its command line tools (`xcodebuild`, `xcrun`). Emitting an Xcode project with `--emit-ios` needs only Go, on any OS.

## Install

Use without installing:

```sh
npx typenative --source main.ts --script
```

Or add to a project:

```sh
npm install typenative -D
npx typenative --source main.ts --output ./bin/myapp
```

Generated projects pin it automatically as a dev dependency.

## Quick start

**1. Run a snippet directly (script mode):**

```sh
npx typenative --source hello.ts --script
```

Transpiles `hello.ts` to `dist/code.go`, builds `dist/native(.exe)`, runs it, and forwards its exit code.

**2. Build a distributable binary:**

```sh
npx typenative --source main.ts --output ./bin/myapp
# Windows: --output ./bin/myapp.exe
```

**3. Interactive mode (no flags):**

```sh
npx typenative
# prompts for TypeScript entry file and output path
```

```sh
npx typenative --script
# opens an editor prompt; runs what you type without saving a file
```

**4. Scaffold a new project:**

```sh
npx typenative --new
# checks Node.js and Go versions, prompts for project name, creates files, and runs npm install
# creates main.ts, package.json (with execute/build scripts), tsconfig.json, README.md, .gitignore
```

The scaffolded `package.json` gives you:

```json
{
  "scripts": {
    "execute": "npx typenative --source main.ts --script",
    "build": "npx typenative --source main.ts --output bin/<name>"
  }
}
```

Scaffolded `tsconfig.json` targets the TypeNative type surface:

```json
{
  "compilerOptions": {
    "target": "es2025",
    "useDefineForClassFields": false,
    "lib": [],
    "types": ["typenative", "typenative/go", "typenative/npm"],
    "strict": true
  }
}
```

`lib: []` disables the standard TypeScript libraries, so `typenative`'s own declarations are the entire type surface, the compiler only accepts what actually transpiles.

`useDefineForClassFields: false` keeps TypeScript's classic class-field order, which is the order TypeNative compiles: `super()`, then parameter properties, then field initializers, then the constructor body. Without it, any target from ES2022 on switches to native class-field semantics, and a field initializer that reads a parameter property (`doubled = this.k * 2` with `constructor(public k: number)`) becomes a type error.

## CLI reference

| Command / Flag         | Mode           | Description                                                                                                                                                                   |
| ---------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `add android`          | scaffold       | Create an `android.json` config file in the current directory (or `--output <file>`). Accepts `--android-id`, `--android-name`, `--android-icon`.                             |
| `add ios`              | scaffold       | Create an `ios.json` config file in the current directory (or `--output <file>`). Accepts `--ios-id`, `--ios-name`, `--ios-icon`.                                             |
| `--source <file>`      | build / script | TypeScript entry file. Relative imports (`./util`) and npm packages are resolved from its directory.                                                                                    |
| `--output <path>`      | build          | Where to copy the compiled binary (or `.apk` for Android, `.app` / `.ipa` for iOS WebView apps). If omitted with `--script`, the temp binary in `dist/` is executed and kept there.        |
| `--script`             | run            | Build to `dist/native(.exe)` and execute immediately with inherited stdio. Combine with `--source`, or omit `--source` to type code into the prompt.                                    |
| `--new`                | scaffold       | Create a new project directory (`main.ts`, `package.json`, `tsconfig.json`, `README.md`, `.gitignore`), check Node.js and Go versions, and run `npm install`.                           |
| `--install-lib [pkg]`  | libs           | Install a third-party pure-Go library (e.g. `github.com/google/uuid`, `gopkg.in/yaml.v3@v3.0.1`, `golang.org/x/sync/...`) and generate automatic `.d.ts` types under `types/go/`. Omit `[pkg]` to sync/regenerate from `.typenative/go/libs.json`. |
| `--skip-checks`        | scaffold/build | Skip the Node.js and Go version checks.                                                                                                                                                 |
| `--skip-install`       | scaffold       | Skip running `npm install` after creating a new project (`--new`).                                                                                                                      |
| `--no-typecheck`       | build / script | Skip the type-check that runs before transpiling.                                                                                                                                       |
| `--allow-js`           | build / script | Compile untyped JavaScript libraries (no `.d.ts`). Each untyped file compiled prints a warning: it runs on dynamic values and is slower than TypeScript. JavaScript with type declarations compiles without the flag. |
| `--target <os/arch>`   | build          | Cross-compile for another platform (`linux/amd64`, `linux/arm64`, `darwin/arm64`, `windows/amd64`, `android`, `android/arm64`, `ios`, `ios/arm64`, … `go tool dist list` shows every pair). `--script` only runs host builds. |
| `--release`            | build / script | Smaller binary: strips symbols and file paths (`-trimpath -ldflags="-s -w"`).                                                                                                           |
| `--gui`                | build / script | A windowed app: no console window on Windows (`-ldflags=-H=windowsgui`). Ignored for other targets.                                                                                     |
| `--emit-go <dir>`      | build          | Write the generated Go (`code.go`, `go.mod`, vendored modules) to `<dir>` instead of building; `go build -C <dir>` builds it.                                                           |
| `--emit-android <dir>` | build          | Generate an Android Studio / Gradle WebView project with compiled `jniLibs/<abi>/libtnapp.so` binaries (requires only Go, no Android SDK or NDK).                                       |
| `--android-id <pkg>`   | build          | Reverse-DNS Android application ID (e.g. `com.example.myapp`).                                                                                                                          |
| `--android-name <name>` | build         | Android display name shown in the launcher.                                                                                                                                             |
| `--android-icon <png>` | build          | Path to a PNG launcher icon for Android builds.                                                                                                                                         |
| `--android-config <f>` | build          | Path to an `android.json` file configuring `appId`, `appName`, `abis`, `permissions`, `minSdk`/`targetSdk`, and release `signing`.                                                      |
| `--emit-ios <dir>`     | build          | Generate an Xcode iOS WebView project (Swift `WKWebView` host + `GoRuntime/`), on any OS. Xcode builds the Go runtime as `libtnapp.a`.                                                  |
| `--ios-id <bundleId>`  | build          | Reverse-DNS iOS bundle identifier (e.g. `com.example.myapp`).                                                                                                                           |
| `--ios-name <name>`    | build          | iOS display name shown on the Home Screen.                                                                                                                                              |
| `--ios-icon <png>`     | build          | Path to a PNG app icon for iOS builds (1024x1024 recommended).                                                                                                                          |
| `--ios-config <f>`     | build          | Path to an `ios.json` file configuring `bundleId`, `appName`, `deploymentTarget`, `archs`, `deviceFamily`, orientations, and `signing`.                                                 |
| `-h`, `--help`         |                | Print the options.                                                                                                                                                                      |
| `-v`, `--version`      |                | Print the TypeNative version.                                                                                                                                                           |

The entry file can also be the last argument (`typenative main.ts --script`), and every option accepts `--flag=value`. Unknown options are an error (exit code `2`). Before building, the CLI checks that Go 1.26 or newer is on the `PATH`.

```sh
# A stripped Linux ARM64 binary, built on any OS
npx typenative --source main.ts --output bin/app-linux-arm64 --target linux/arm64 --release
```

Exit codes from `--script` are the exit code of your program. Before anything is built, the entry file and its imports are type-checked with the nearest `tsconfig.json` (or TypeNative's defaults: `lib: []` plus the `typenative` declarations); type errors print as `main.ts:4:7: error TS2322: …` and exit `1`. TypeScript TypeNative can't compile yet is an error too (`main.ts:2:1: error: Unsupported syntax: WithStatement`), not a guess. A non-zero `go build` prints `go build failed:` plus the compiler output and exits `1`.

Errors point at your TypeScript, not the generated Go: `dist/code.go` carries Go line directives, so `go build` errors and panic stack traces report `.ts` files and lines (`main.ts:12`).

## Writing TypeNative-compatible TypeScript

TypeNative supports a growing subset of TypeScript, not the whole language. The source of truth is [conformance.md](conformance.md). Every supported feature links to a runnable probe in [conformance/](conformance/).

**Language highlights that work today:**

- `let`/`const`, functions, arrow functions, closures, recursion, rest/spread, default and optional params, destructured params, `arguments`.
- Classes (inheritance, static members/blocks, getters/setters, parameter properties, abstract, `implements`, decorators on classes and methods), interfaces, type aliases, generics (constraints, defaults), namespaces, enums (numeric, string, computed, `const`), tuples.
- `if`/`switch` (incl. fallthrough), `for`/`for...of`/`for...in`/`while`/`do...while`, labeled loops, `try`/`catch`/`finally` (`throw` → `panic`, catch via `defer`/`recover`), ternaries, optional chaining, nullish coalescing (`??`/`??=`), `in`, `typeof`, `instanceof`, `delete`, logical assignment.
- `async`/`await`, generators and async generators (`for await`), custom iterators (`*[Symbol.iterator]()`), tagged templates (`String.raw`), `using` (`[Symbol.dispose]`), `new.target`, `import.meta.url`, `import = require` / `export =`, dynamic `import()`.
- Type system: literal and template-literal types, union/intersection types, conditional types with `infer`, `keyof`/mapped/indexed-access types, utility types (`Partial`, `Readonly`, `Pick`, `Omit`, `Required`, `NonNullable`, `Record`), `as const`, `satisfies`, type guards (`p is T`), assertion functions.
- Runtime values: `bigint` literals (`2n ** 64n`) and `symbol` keys.
- JSX: `.tsx` files render to HTML strings.

**Standard library that works today:**

| Area            | What to use                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Console         | `console.log`/`error`/`warn`, `console.time`/`timeEnd`, `assert` (→ `panic` on failure)                                                                                                                                                                                                                                                                                                                                         |
| `Array`         | `push`/`pop`, `shift`/`unshift`, `slice`/`splice`/`concat`, `map`/`filter`/`reduce`/`reduceRight`, `find`/`findLast`/`findIndex`/`findLastIndex`, `some`/`every`/`forEach`/`includes`/`indexOf`/`lastIndexOf`, `sort` with comparator, `flat`/`flatMap`, `fill`, `at`, `entries`, `join`, `reverse`, change-by-copy (`toSorted`/`toReversed`/`toSpliced`/`with`/`copyWithin`), `Array.from`, `Array.isArray`, `new Array<T>(n)` |
| `Object`        | `assign`, `keys`/`values`/`entries`, `fromEntries`, `hasOwn`, `defineProperty`, `getOwnPropertyNames`, integrity (`freeze`/`seal`/`preventExtensions` + `isFrozen`/`isSealed`/`isExtensible`), spread of records → Go maps                                                                                                                                                                                                      |
| `String`        | `split`/`slice`/`replace`/`replaceAll`, `padStart`/`padEnd`, `repeat`, `match`/`matchAll`/`search`, `includes`/`startsWith`/`endsWith`, `indexOf`/`lastIndexOf`, char codes (`charAt`/`charCodeAt`/`fromCharCode`), `at`, `trim`/`trimStart`/`trimEnd`, `normalize`, `localeCompare`, `String.raw`                                                                                                                              |
| `Number`/`Math` | `parseInt`/`parseFloat`, `toFixed`/`toPrecision`/`toString(radix)`, `Number.isInteger`/`isNaN`/`isFinite` + `MAX_SAFE_INTEGER` & friends, full `Math` (trig, hyperbolic, `log*`, `cbrt`/`hypot`, `min`/`max` incl. spread, constants)                                                                                                                                                                                           |
| `Map`/`Set`     | Full `set`/`get`/`has`/`delete`/`clear`/`size`, `forEach`, `keys`/`values`, `for...of` iteration (→ ordered Go maps), Set operations (`union`/`intersection`/`difference`/`symmetricDifference`/`isSubsetOf`/`isSupersetOf`/`isDisjointFrom`), `WeakMap`/`WeakSet`                                                                                                                                                              |
| `Promise`       | `new Promise` (resolve + reject), `then`/`catch`/`finally`, `resolve`/`reject`, `all`/`race`/`allSettled`/`any` (→ goroutines over channels)                                                                                                                                                                                                                                                                                    |
| `Date`          | `new Date()` / `new Date(ms)`, `getTime`/`valueOf`, local + UTC getters, `toISOString`/`toDateString`/`toTimeString`, `Date.now()`, `Date.UTC()`                                                                                                                                                                                                                                                                                |
| `JSON`          | `parse` / `stringify`                                                                                                                                                                                                                                                                                                                                                                                                           |
| `RegExp`        | Literals + `new RegExp()`, `test()`, `exec()` with named groups (`.groups`), flags `i`/`m`/`s`/`g`/`y`/`u`, stateful `lastIndex` for `/g` loops, `source`/`flags`/`global`/... properties. Backreferences, lookahead and lookbehind run on a small backtracking engine (RE2 does not support them)                                                                                                                              |
| Globals         | `setTimeout`/`clearTimeout`, `setInterval`/`clearInterval`, `queueMicrotask`, `structuredClone`, `globalThis`, `encodeURIComponent`/`decodeURIComponent`, `isNaN`/`isFinite`, `NaN`/`Infinity`                                                                                                                                                                                                                                  |
| `process`       | `argv`, `platform` (→ Node-style names), `env`, `cwd`, `exit`, `exitCode`, `hrtime`, `stdout`/`stderr`/`stdin`, `on('exit')`, … (see [node:process](conformance.md#nodeprocess))                                                                                                                                                                                                                                                |

**Node built-ins (import with the `node:` prefix, mapped to Go helpers):**

```ts
import path from 'node:path';
import * as fs from 'node:fs';
import { platform } from 'node:os';
import * as childProcess from 'node:child_process';

path.join('a', 'b');
fs.readFileSync('file.txt', 'utf-8');
childProcess.spawnSync('go', ['version'], { encoding: 'utf-8' });
```

Supported: `path`, `fs` (sync, callbacks, `fs/promises`, streams), `os`, `process`, `buffer`, `url` (`URL`, `URLSearchParams`), `util`, `assert`, `crypto` (hashes, ciphers, keys, signatures, `X509Certificate`, `crypto.subtle`), `zlib`, `events`, `stream` (+ `stream/web`: `ReadableStream` & co.), `readline`, `child_process` (with `fork` / IPC), `cluster`, `timers`, `perf_hooks`, `querystring`, `string_decoder`, networking (`net`, `dns`, `http`, `https`, `http2`, `tls`, `dgram`, global `fetch` with `Blob` / `FormData`), `async_hooks` (`AsyncLocalStorage`), `diagnostics_channel` (with `tracingChannel`), `test` (the `node:test` runner, with `mock.timers`), `worker_threads` (workers as child processes) and `sqlite` (`DatabaseSync` on a bundled pure-Go SQLite: no cgo, no network at build time) and more, with Node's signatures (import as `node:x` or `x`). Callbacks, timers and I/O run on one event loop, as in Node. `node:readline.question()` exists as a TypeNative sync extension for self-hosted prompts. Per-API status: [conformance.md](conformance.md#node-builtins-node).

**Direct Go access (import with the `go:` prefix):**

```ts
import { Println, Sprintf } from 'go:fmt';
import { ToUpper } from 'go:strings';

Println(Sprintf('hi %s', ToUpper('bob')));
```

The full Go standard library is declared for typechecking (`npm run gen:go`), with 154 packages probed — see [conformance.md](conformance.md#go-bridges-gostar).

You can also install third-party pure-Go libraries with `--install-lib` and get automatic `.d.ts` files under `types/go/` (picked up automatically by `tsconfig.json` and VS Code):

```sh
npx typenative --install-lib github.com/google/uuid
npx typenative --install-lib gopkg.in/yaml.v3@v3.0.1
```

```ts
import * as uuid from 'go:github.com/google/uuid';

console.log(uuid.NewString());
```

See [docs/go-interop.md](docs/go-interop.md#third-party-go-libraries---install-lib) for version pinning, subpackage expansion, transitive API types, and sync/restore (`typenative --install-lib`).

**npm packages:**

```ts
import { helper } from 'my-lib';
```

Resolved by walking up to `node_modules/<name>` (TypeScript source preferred, CommonJS normalized to ESM). Local ambient `.d.ts` declarations (`declare module "my-lib" { ... }`) are used to inject precise parameter/return types.

JavaScript packages with type declarations (`types` / `typings` in package.json, a `.d.ts` beside the entry, `@types/<name>`, or a local `declare module`) compile as they are. Untyped JavaScript needs `--allow-js`. It then compiles onto dynamic values, which are slower than typed code, and the build prints a warning for each untyped file.

Type mappings to keep in mind: `number` → `float64`, `boolean` → `bool`, nullable `T | null` → Go pointer, `Record<K, V>` / key-indexed objects → Go maps, object types → Go structs (copied by value, unlike JS references).

## Examples

Hello world:

```ts
console.log('Hello, World!');
```

```sh
npx typenative --source hello.ts --script
```

Files and paths:

```ts
import path from 'node:path';
import * as fs from 'node:fs';

const dir: string = path.dirname(path.resolve('data.txt'));
const text: string = fs.readFileSync(path.join(dir, 'data.txt'), 'utf-8');
console.log(text.toUpperCase());
```

Classes and maps:

```ts
class Counter {
  count: number = 0;
  inc(): void {
    this.count++;
  }
}

const seen: Map<string, number> = new Map();
seen.set('a', 1);
const c: Counter = new Counter();
c.inc();
console.log(`count=${c.count} seen=${seen.get('a')}`);
```

Desktop, Android and iOS GUI apps from one source are covered in
[their own section](#desktop-android-and-ios-gui-apps) below.

Complete, runnable projects, including Node-vs-TypeNative benchmarks for
each, live in [examples/](examples/). The flagships are
[yaml-cli](examples/yaml-cli/): the `yaml` package's own CLI compiled from its
unmodified source, matching Node's output on all 1,608 yaml-test-suite cases,
and [marked-cli](examples/marked-cli/): the `marked` markdown parser's CLI,
also from unmodified source, matching Node on all 2,859 cases of marked's spec
suites (CommonMark, GFM, its own tests and ReDoS inputs). The newest,
[react-compiler](examples/react-compiler/), compiles the React Compiler
itself (`babel-plugin-react-compiler` on Babel 7.29 and zod 4 — the largest
codebase yet), matching Node on every parity fixture, 3.6x faster per file and
1.6x faster on a 64 KB component file. [tsc](examples/tsc/) compiles the full
upstream TypeScript compiler (`tsc` v6.0.3, 81 files, ~178K lines) to a single
native binary with 100% byte-for-byte parity across all 23 workloads (including
incremental `.tsbuildinfo`, `--build` project references, `--watch`, and
type-checking TypeNative's own `src/`), starting 10.3x faster than Node.

## Desktop, Android and iOS GUI apps

Programs written against [`@webviewjs/webview`](https://www.npmjs.com/package/@webviewjs/webview) compile into GUI apps: a native window on the desktop, an Android app hosting the system WebView, or an iOS app hosting `WKWebView`. The same source also runs under Node.js with the npm package; compiled programs need neither the package nor a C toolchain.

```ts
import { Application } from '@webviewjs/webview';

const app = new Application();
const win = app.createBrowserWindow({ title: 'Hello', width: 800, height: 600, logical: true });
win.createWebview({ html: '<h1>Hello from a native window</h1>' });
app.run();
```

### Desktop

```sh
npx typenative --source app.ts --output hello.exe --gui --release
```

`--gui` hides the console window on Windows. Windows embeds the system WebView2, macOS embeds `WKWebView`, and Linux embeds WebKitGTK—all in pure Go with no cgo. When a platform's webview isn't available (or with `TYPENATIVE_WEBVIEW=browser`), it falls back to Chrome, Edge or Chromium in app mode. [conformance.md](conformance.md#native-app-windows-webviewjswebview) lists the supported API, and [desktop-notes](examples/desktop-notes/) is a complete app.

### Android

The same source becomes an Android app. Your program is compiled as a pure-Go (`CGO_ENABLED=0`) binary, packaged as `lib/<abi>/libtnapp.so`, and launched by a small Java `MainActivity` that hosts `android.webkit.WebView`. No Android NDK is needed, and the direct APK build runs offline without Gradle.

```sh
# Emit an Android Studio / Gradle project (needs only Go)
npx typenative --source app.ts --emit-android ./android-app --android-id com.example.hello --android-name "Hello"
gradle -p ./android-app assembleDebug

# Or build a signed APK directly (needs JDK 11+ and the Android SDK)
npx typenative --source app.ts --output hello.apk --android-id com.example.hello --android-name "Hello" --release
adb install -r hello.apk
adb logcat -s TypeNative
```

- **Configuration:** run `npx typenative add android` to scaffold `android.json`. `--android-id`, `--android-name` and `--android-icon` cover the basics. An `--android-config android.json` file also sets the version, `minSdk` / `targetSdk` / `compileSdk`, ABIs (`arm64-v8a`, `armeabi-v7a`, `x86_64`, `x86`; default `arm64-v8a`), permissions, orientation, cleartext traffic and release `signing`. CLI flags override the file. `--target android/<arch>` builds a single architecture.
- **Signing:** without a `signing` block, a debug keystore is created once at `dist/android-debug.keystore` and reused, so the APK installs right away with `adb install`.
- **Supported API:** windows and webviews, `loadUrl` / `loadHtml`, `evaluateScript`, IPC (`onIpcMessage`, `expose`), `registerProtocol`, notifications, `openFileDialog`, fullscreen, content protection and DevTools (`chrome://inspect`). Desktop-only features (menus, tray icons, window position and size) are safe no-ops.
- **Runtime:** `node:fs`, `node:http` and `node:sqlite` work, so an app can serve its UI from a local `http://127.0.0.1` server. `os.homedir()` is the app's private files directory, `os.tmpdir()` its cache directory, and `console.log` / `console.error` go to Logcat under the `TypeNative` tag. Rotation keeps the process running and emits `resize`; the Back button walks WebView history first.

[docs/android-webview.md](docs/android-webview.md) has the full reference, and [examples/android-hello/](examples/android-hello/) is a complete app that builds for both desktop and Android.

### iOS

The same source also becomes an iOS app. iOS doesn't let an app spawn child processes, so your program runs in-process instead: it's built as a C static library (`libtnapp.a`, `go build -buildmode=c-archive`) and started by a small Swift `ViewController` that hosts `WKWebView`. The two talk over the same authenticated loopback bridge as Android.

```sh
# Emit an Xcode project (needs only Go; works on Windows, Linux and macOS)
npx typenative --source app.ts --emit-ios ./ios-app --ios-id com.example.hello --ios-name "Hello"

# Or build directly on macOS with Xcode: a Simulator .app, or a device .ipa
npx typenative --source app.ts --output hello.app --ios-id com.example.hello --ios-name "Hello"
npx typenative --source app.ts --output hello.ipa --ios-id com.example.hello --ios-name "Hello" --release
```

- **Xcode project:** open `./ios-app/<Name>.xcodeproj` on a Mac. A `Build Go Runtime` Run Script phase compiles `GoRuntime/` into `libtnapp.a` for the active SDK (`iphoneos` or `iphonesimulator`) and architecture (`arm64` / `x86_64`).
- **Configuration:** run `npx typenative add ios` to scaffold `ios.json`. `--ios-id`, `--ios-name` and `--ios-icon` cover the basics. An `--ios-config ios.json` file also sets the version and build number, `deploymentTarget`, SDK, `archs` (default `arm64`), iPhone / iPad device families, orientations, `allowsArbitraryLoads`, `Info.plist` usage descriptions and `signing`. CLI flags override the file. `--target ios/<arch>` picks one architecture (`arm64`, or `amd64` for an x86_64 Simulator).
- **Signing:** for a signed device `.ipa`, set `signing.teamId` (and optionally `codeSignIdentity`, `provisioningProfile`, `exportMethod`). Without a `signing` block you get an unsigned `.app` for the Simulator or an unsigned `.ipa`.
- **Supported API:** windows and webviews, `loadUrl` / `loadHtml`, `evaluateScript`, IPC (`onIpcMessage`, `expose`), `registerProtocol` (`WKURLSchemeHandler`), notifications, `openFileDialog` (document picker), fullscreen, content protection and Safari Web Inspector (iOS 16.4+). Desktop-only features (menus, tray icons, window position and size) are safe no-ops.
- **Runtime:** `node:fs`, `node:http` and `node:sqlite` work, and local networking is allowed by default. `os.homedir()` and the working directory are the app's `Documents` directory, `os.tmpdir()` its `Caches` directory, and `process.platform` is `'ios'`. Rotation emits `resize` with the new size and scale factor. `--script` isn't available for iOS.

[docs/ios-webview.md](docs/ios-webview.md) has the full reference, and [examples/ios-hello/](examples/ios-hello/) is a complete app with an `ios.json`.

## How it works

```text
main.ts --(type-check)--(parse)--> normalized JSON AST --(transpileToNative)--> dist/code.go --(go build)--> dist/native(.exe) --run/copy--> your binary
```

- **Type-check:** Both the Node CLI and the self-hosted binary share `src/typecheck.ts` — building a TypeScript program with the `typescript` npm package under Node or the embedded vendored TypeScript compiler (`vendor/typescript/`) in `native/typenative`.
- **Parse:** Both runtimes share `src/parse-ast.ts`, normalizing the TypeScript AST into the same `{ kind: "Xxx", line, column, ... }` shape consumed by `src/transpiler.ts` (reusing `SourceFile`s already parsed during type-checking).
- **Transpile:** `transpileToNative(code, { parse, readFile })` in `src/transpiler.ts` lowers the AST to Go, resolving relative and npm imports into additional Go files (`TranspileResult { main, files, diagnostics }`). Generated statements carry `/*line file.ts:line:col*/` directives; `diagnostics` lists source the transpiler can't compile.
- **Build:** `run()` in `src/index.ts` writes `dist/code.go` (+ one Go file per module) and `dist/go.mod`, cleans stale `dist/*.go`, shells out to `go build -C dist` (with `GOOS` / `GOARCH` for `--target`), then either executes it (`--script`, stdio inherited) or copies it to `--output`. Internal Go modules (`node:sqlite`'s driver, zlib's Brotli codec, `fs.watch`'s fsnotify, etc., shipped in `govendor/`) are copied under `dist/tnvendor` and wired in with `replace` directives so built-in builds stay offline, while user-installed Go libraries (`--install-lib`) are merged from `.typenative/go/go.mod` and `go.sum` using Go's module cache.

## Testing and conformance

`npm test` is `npm run conformance`: every `conformance/*.ts` probe is type-checked, transpiled, built with `go`, executed, and must exit `0` (`npm run conformance:parallel` runs them concurrently). Results print per category (`syntax` / `semantics` / `lib`) plus a total pass rate; any failure exits non-zero and lists the first diagnostic line (`*.go:line`, `panic:`, `Unsupported syntax`, `Error`).

CI (`.github/workflows/ci.yml`) runs `npm run build`, `npm run check:go-types` and the conformance suite on Ubuntu, Windows and macOS with Node 26 and Go 1.26, and a Linux job that builds the self-hosted compiler, checks the bootstrap fixpoint (`npm run bootstrap:check`) and runs the suite through it. Releases are cut from `TypeNative_*` tags via trusted publishing, from a fresh `npm run build`.

When adding a feature: add a probe, link it from [conformance.md](conformance.md), and keep the ✅/❌ matrix honest gaps are documented, not hidden.

`npm run perf` runs the [performance/](performance/) probes. Each is a micro-benchmark of one hot path (string `+=`, `Map` lookups, `switch` over a discriminated union, `any` property access, regex, …), timed under Node.js and as a TypeNative binary, with checksums that must match. Results and notes on the slow paths are in [performance/README.md](performance/README.md).

## Self-hosted native compiler

TypeNative compiles itself. `src/native/main.ts` links TypeNative with the vendored TypeScript compiler (`vendor/typescript/`) into a single standalone `typenative` binary that needs no Node.js or external parser process at runtime and emits the same Go as the npm package:

```sh
npm run build
npm run build:native   # builds native/typenative + copies native/lib/lib.*.d.ts
native/typenative --source app.ts --script
```

Standard library `.d.ts` files are discovered automatically from `$TS_LIB_DIR`, `native/lib/`, or `node_modules/typescript/lib/`. Verify parity with `node scripts/conformance.mjs --native`, and that the binary reproduces its own Go and type-checking diagnostics with `npm run bootstrap:check`.

## License

MIT [LICENSE](LICENSE).
