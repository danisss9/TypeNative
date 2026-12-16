# Changelog

All notable changes to TypeNative will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.8.2] - 2026-12-16

### Added

- **Android HTML file inputs:** the generated `MainActivity` now overrides
  `WebChromeClient.onShowFileChooser()`, so `<input type=file>` /
  `<label for=file>` work in the Android WebView without app-side plumbing.
  Single, multiple, and `save` modes are supported, `<input accept>` filters
  (MIME types and extensions) are mapped to document-picker MIME filters, and
  picked `content://` URIs are copied into app cache and returned to the page as
  `file://` paths. Previously only `win.openFileDialog()` from the Go side could
  open a picker.
- **`android.json` `fitSystemWindows` (default `true`):** the generated shell
  pads the WebView by the system window insets, so page content stays clear of
  the status and navigation bars on Android 15 edge-to-edge builds. Set it to
  `false` (or override `MainActivity.java`) for pages that draw their own chrome.
- **`ios.json` `fitSafeArea` (default `false`):** opt into pinning the
  `WKWebView` frame to `view.safeAreaLayoutGuide` (with
  `contentInsetAdjustmentBehavior = .never`) instead of the default edge-to-edge
  layout, mirroring Android's `fitSystemWindows`.
- **Emitted-project customization hooks:** `android.json` / `ios.json` accept
  `templateOverrides` (replace a generated file) and `extraSources` (add files
  or directories), with `{appId}`, `{packagePath}`, `{appName}`, `{bundleId}`,
  and `{productName}` placeholders. Extra `.swift` files placed in `Sources/` are
  registered in the generated `project.pbxproj`, so they compile without manual
  Xcode edits. Added `src/project-files.ts` for the shared copy/placeholder
  logic.

### Fixed

- **Android 15 window insets:** generated `MainActivity` no longer draws the
  WebView underneath the translucent status and navigation bars. Padding is
  recomputed from the insets on every dispatch (rotation, IME, immersive
  fullscreen), and the metrics sent to the page describe the padded content area
  so `window.innerWidth` / `innerHeight` match the visible box.
- **WebView metrics on inset changes:** the layout listener tracks the content
  size (view size minus padding) rather than the raw view size, so a system-bar
  inset change - which does not resize the view - still emits a fresh `metrics`
  event.
- **iOS metrics:** `metrics` and resize events now report the `WKWebView`'s own
  bounds instead of `view.bounds`, which diverge when `fitSafeArea` is enabled.
- **iOS `fitSafeArea` build break:** the generated `ViewController.swift` set
  `contentInsetAdjustmentBehavior` on the `WKWebView` itself, which has no such
  member, so `--output app.ipa` failed to compile in Xcode. It is now set on the
  WebView's `scrollView`, where the property lives.

## [0.8.1] - 2026-12-09

### Added

- **Third-party Go library support (`--install-lib`):** install pure-Go modules
  from the Go ecosystem (e.g., `github.com/google/uuid`,
  `gopkg.in/yaml.v3@v3.0.1`, `golang.org/x/sync/...`) and import them directly
  via `go:<import-path>`.
  - Generates per-package `.d.ts` declarations under
    `types/go/<import-path>.d.ts` and managed Go module state and metadata under
    `.typenative/go/` (`go.mod`, `go.sum`, `libs.json`, `metadata.json`);
    running bare `--install-lib` restores/regenerates declarations from
    `.typenative/go/libs.json`.
  - Automatically expands module roots without root `.go` files to non-internal
    subpackages, generates transitive type declarations for referenced
    third-party packages, and rejects cgo packages to preserve cross-compilation.
  - Added `golibgen/` code generator, `src/go/libs.ts`, CLI/Go interop docs,
    and `npm run test:go-libs` (`scripts/test-go-libs.mjs`).
- **AOT regular expression compiler (`src/regex_aot.ts`):** compiles static
  JavaScript regular expressions ahead-of-time into Go code for faster matching
  on hot paths, alongside regex VM lookaround, repeat, and backreference fast
  paths.

### Changed

- **Faster compression (`node:zlib`):** swapped vendored Brotli from
  `github.com/andybalholm/brotli` to `github.com/molecule-man/go-brrr`
  (`v1.3.1`) and switched `flate`/`gzip`/`zlib` (and zip/iter helpers) to
  `github.com/klauspost/compress` (`v1.20.5`).
- **Runtime and transpiler performance optimizations:**
  - Replaced linear polymorphic IC scan with a 16-slot direct-mapped perfect
    hash (`tnPICTable`) and unboxed `tnDynVal` const locals; split
    `TnRecordOf`, `TnNumber`, `TnAs`, `TnLength`, and `TnRegex.program` into
    inlineable fast paths + noinline slow paths, and added inline `tnHitMethod`
    dispatch for structural interface calls.
  - Optimized `Intl.NumberFormat` currency fast path, direct `Buffer` base64
    decode & 4-char lookup table, hoisted `DataView` bounds-check and float
    round-trip elimination, `EventEmitter` 1-listener emit fast path,
    generation-guarded `[]byte` views for WebAssembly memory loads, linked-list
    `AsyncLocalStorage` context propagation, and `stream/web` promise settling.
  - Added typed JSON `[]string`/`[]float64` & Clinger decimal fast paths, int32
    private constructor fields, 2-digit string accumulator formatting, 64/128-bit
    BigInt fast paths, and an ASCII collation table.
- **Faster async code and dynamic access at run time:** the mongodb-driver
  example's warm `bench-wire 500` loop takes 773 ms instead of 900 ms (Node:
  414 ms).
  - Async function bodies run on reused goroutines, so a deep call no longer
    grows a fresh goroutine stack by copying it.
  - A getter read through a dynamic property access calls its method directly
    instead of through `reflect.Value.Call`.
  - Dynamic conversions return identity cases (a value already of the type,
    anything into `any`, `null`/`undefined`, a scalar into a pointer to its
    type) and plain callback adapters (including `(...args) => void`) without
    the reflective slow path.
  - Indexing a short ASCII string (up to 256 bytes) skips the string-index
    cache.
- The angular-templates benchmark takes `--flat`, which generates templates
  whose `@let` and `#ref` bindings all live in the root view.

### Fixed

- Fixed native CI stack overflow in `typeof` / `instanceof` single-assertion
  narrowing, recursive nested slice literal element typing, and loop slice
  hoisting when a slice variable is captured or non-local.

## [0.8.0] - 2026-12-04

### Added

- **Untyped JavaScript libraries behind `--allow-js`:**
  - Plain JavaScript / CommonJS packages and relative `.js` / `.mjs` / `.cjs`
    files without type declarations now compile with `--allow-js`. Their
    imports are typed `any` (TS7016 is accepted).
  - The code runs on dynamic values, so each untyped file compiled prints a
    warning that it is slower than TypeScript.
  - Without the flag, the build stops with a hint to use it. With
    `--no-typecheck`, it reports an explicit error instead of silently dropping
    the import.
  - JavaScript with declarations (`types` / `typings`, a sibling `.d.ts`,
    `@types/<name>`, a local `declare module`) compiles as before, with no flag.
  - npm resolution also reads `exports` and `.mjs` / `.cjs` entries.
- **Android WebView application compilation (`@webviewjs/webview`):** compile
  TypeScript WebView apps into standalone Android Studio / Gradle projects
  (`--emit-android <dir>`) or directly into signed APKs (`--output app.apk`)
  with zero CGO and no Android NDK required.
  - Added `nodeWebviewOS@android` Go backend in `src/node/webview.ts` talking
    to a zero-dependency Java `MainActivity` (`android.webkit.WebView`) over an
    authenticated loopback TCP NDJSON bridge (`loadUrl`, `loadHtml`,
    `evaluateScript`, `initScript`, `reload`, `zoom`, `expose()` RPC,
    `onIpcMessage()`, `registerProtocol()` via `shouldInterceptRequest()`,
    `Notification`, `openFileDialog()`, `setFullscreen()`,
    `setContentProtection()`, and resize/close lifecycle events).
  - Added `src/android.ts` with multi-ABI pure-Go static binary packaging
    (`arm64-v8a`, `armeabi-v7a`, `x86_64`, `x86`), Gradle project generation,
    offline direct APK assembly (`aapt2` + `javac` + `d8` + `zipalign` +
    `apksigner`), and CLI/JSON configuration (`--target android`,
    `--android-id`, `--android-name`, `--android-icon`, `--android-config`).
  - Added `examples/android-hello`, `docs/android-webview.md`, CLI docs, and
    automated build + live mock bridge test suite (`scripts/test-android.mjs`).
- **iOS WebView application compilation (`--emit-ios`, `.app` / `.ipa`):**
  compile TypeScript WebView apps into Xcode projects (`--emit-ios <dir>`) or
  directly into `.app` / `.ipa` bundles on macOS (`--output app.app` /
  `app.ipa`, with a clear diagnostic elsewhere).
  - Runs the TypeScript/Go program in-process as a C archive (`libtnapp.a`,
    `go build -buildmode=c-archive`) launched by a Swift `ViewController`
    hosting `WKWebView` over the shared authenticated loopback TCP NDJSON
    mobile bridge (`TYPENATIVE_<OS>_BRIDGE` / `_TOKEN`); `os.platform()`
    reports `"ios"` under the iOS host.
  - Added `--ios-id`, `--ios-name`, `--ios-icon`, and `--ios-config`
    (`ios.json`) metadata options, `examples/ios-hello`, `docs/ios-webview.md`,
    and automated emission + bridge verification (`scripts/test-ios.mjs`,
    `npm run test:ios`).
- **Capacitor & Cordova runtime host for Android and iOS (`--capacitor`):**
  opt-in Capacitor host integration for mobile `@webviewjs/webview` apps,
  auto-enabled whenever Capacitor or Cordova plugins are installed in
  `node_modules` (or toggled explicitly via `--capacitor` or
  `"capacitor": true|false` in Android/iOS config).
  - Added `src/capacitor.ts` for automatic discovery of `@capacitor/*` plugins
    (Java/Kotlin `@CapacitorPlugin` / `@NativePlugin` classpath scanning,
    Swift/Objective-C plugin class scanning, Swift Package Manager and
    CocoaPods metadata) and Cordova plugins (`plugin.xml` parsing for JS
    modules, `config-file` merges, native sources/resources/frameworks, and
    hook warnings), plus static `registerProtocol()` scheme extraction.
  - Added Capacitor Android host emission (`emitCapacitorAndroidProject` and
    `buildAndroidApkGradle` in `src/android.ts`): generates a Gradle project
    using `BridgeActivity` and `BridgeWebViewClient`, wires
    `@capacitor/android`, plugin subprojects (`capacitor.settings.gradle`,
    `app/capacitor.build.gradle`, `capacitor.config.json`,
    `capacitor.plugins.json`), and a `capacitor-cordova-android-plugins`
    subproject with `cordova.js` / `cordova_plugins.js` public assets.
  - Added Capacitor iOS host emission (`emitCapacitorIosProject` in
    `src/ios.ts`): generates an Xcode project using `CAPBridgeViewController`
    with Swift Package Manager (`CapApp-SPM/Package.swift`) by default and
    automatic CocoaPods fallback (`Podfile` +
    `capacitor-cordova-ios-plugins/CordovaPlugins.podspec`) when Cordova or
    CocoaPods-only plugins are present.
  - Added automated Capacitor & Cordova verification suite
    (`scripts/test-capacitor.mjs`, `npm run test:capacitor`).
- **Mobile config scaffolding (`add android` / `add ios`):** added
  `typenative add android` and `typenative add ios` commands to create starter
  `android.json` / `ios.json` files (inferring `appName` and
  `appId`/`bundleId` from `package.json` or the directory name, with
  `--android-*`/`--ios-*` and `--output` overrides, refusing to overwrite
  existing files).
- **Embedded native desktop WebViews on macOS and Linux (`@webviewjs/webview`):**
  added pure-Go (`purego`, zero cgo) embedded **WKWebView** (`NSWindow` +
  `WKWebView`) on macOS and **WebKitGTK** (`libwebkit2gtk-4.1` / `4.0` + GTK 3)
  on Linux in `src/node/webview_desktop.ts`, supporting navigation/scripting,
  IPC (`window.ipc.postMessage` / `expose`), custom protocols, native menus,
  `openFileDialog`, and native window controls across Windows, macOS, and Linux
  (falling back to Chrome/Edge/Chromium app mode when no native runtime is
  present).
- **Upstream TypeScript compiler (`tsc` 6.0.3) example (`examples/tsc`):**
  compiles the full unmodified upstream TypeScript 6.0.3 compiler (81 files,
  ~178K lines) natively into a single Go binary (`47.3 MB`) with a 23-case
  byte-for-byte parity harness against Node.js (`23/23`) and a 6-workload
  benchmark comparing Node.js `tsc`, TypeNative `tsc`, and TypeScript 7
  (`tsgo`).
- **CLI environment checks and scaffolding flags:** `--new` now checks Node.js
  and Go versions (prompting to continue if missing or outdated) and runs
  `npm install` automatically; added `--skip-checks` and `--skip-install` to
  bypass them.
- **Android emulator and iOS simulator conformance suites:** added
  `npm run conformance:android` / `npm run conformance:ios` and CI matrix jobs
  running the conformance suite on an Android emulator and iOS simulator.

### Changed

- **Self-hosted native compiler embeds TypeScript 6.0.3 in-process:** replaced
  the external `tsparser` process with the unmodified vendored TypeScript 6.0.3
  compiler (`vendor/typescript/`, promoted from `examples/tsc/vendor/typescript/`
  and shared by both `examples/tsc` and `native/typenative`).
  - Unified AST parsing (`src/parse-ast.ts`) and type-checking
    (`src/typecheck.ts`) across the Node CLI (`src/cli.ts`), conformance workers
    (`scripts/conformance-worker.mjs`), and the self-hosted native entrypoint
    (`src/native/main.ts` + `src/native/ts-vendor.ts`), reusing `SourceFile`s
    parsed during type-checking.
  - `npm run build:native` now emits a single standalone `native/typenative`
    binary plus `native/lib/lib.*.d.ts` (resolved automatically via
    `$TS_LIB_DIR`, adjacent `native/lib/`, or `node_modules/typescript/lib/`,
    with `GOFLAGS=-gcflags=-l` by default to keep Go compilation under 2 GB RAM
    on CI runners).
  - Updated `scripts/bootstrap-check.mjs` to verify both the Node vs native
    byte-for-byte Go fixpoint (158 Go files) and type-check parity across
    default `types/` and standard-lib `tsconfig.json` projects.
- **Transpiler, dynamic runtime, and whole-program performance (`src/transpiler.ts`, `src/node/`):**
  - **Hidden-class `TnMap` layout & inline caches:** introduced hidden-class
    shapes (`tnShape` / `tnShapeSlot`) with dense typed storage
    (`nums []float64` + `vals []interface{}`), monotonic `generalize()`, and
    ASCII string bitmasks; moved rare dictionary/accessor fields into a lazy
    `dict *tnMapDict[K, V]` pointer (shrinking `TnMap` from 152 B to 72 B /
    5-pointer `ptrdata`); added 4-slot polymorphic `tnPIC` with `s0` fast path,
    `tnFlagHasAccessor`, 32K `tnMegaCache` with negative-hit caching
    (`missingSlot`), loop-hoisted shape-guarded ICs, shape-transition store ICs
    (`TnSetIC` / `TnSetFloatIC` / `TnSetICSlice` / `TnSetICEmptySlice`), and
    strict equality / nil / undefined / truthy peek ICs (`TnGetEqFloatIC`,
    `TnGetEqStrIC`, `TnGetIsUndefinedIC`, `TnGetIsNilIC`, `TnGetTruthyIC`).
  - **Constructor shapes, codegen & dispatch fast paths:** pre-shaped
    constructor prologues (`tnBuildCtorShape` + `tnShape.ctorRoot`),
    non-variadic `TnNew0..3` / `TnCallValue0..3` / `TnEmit0..2`, Go type-switch
    and jump-table lowering for discriminated unions and numeric/enum int32
    `switch` statements (`TnGetSwitchIntIC`, `TnSwitchInt`), flattened
    `a?.b?.c ?? fallback` chains, direct `arr.entries()` `for…of` lowering,
    read-only erased-generic array specialization (`specializeErasedCall`),
    direct read-only struct-to-struct literals, inline receiver type switches
    at typed dispatcher call sites, int32 `#private` fields and parameter
    prologues, error-return exception twins, phantom-brand union unwrapping
    (`__String` → `string`), compile-time int32 enum bitwise folding, dense
    integer-keyed `const` lookup slices, `Map` type propagation +
    `TnCloneJS()`, and `O(1)` `blockBindingsCache` / memoized AST analysis
    (cutting self-host `npm run build:native` from 126 s to ~70 s).
  - **Strings, collections, JSON, Wasm, RegExp & typed arrays:** one-pass ASCII
    `toUpperCase` / `toLowerCase`, stack-buffered template number formatting
    and `s = s + …` `strings.Builder` lowering, allocation-free primary-level
    `localeCompare`, cached Unicode runes in `tnStrIdx`, backward-shift
    hash-tagged `Map`/`Set` deletion and lazy-indexed ES2025 Set algebra,
    reflection-free typed JSON slices and `Object.fromEntries`, per-type
    `structuredClone` plans, buffered stable merge sort, direct Go leaf
    evaluation for `WebAssembly` exports, RegExp lookbehind/word-start
    prefilters, and inlineable LE/BE `DataView` / `TypedArray` fast paths.
  - **Benchmarks & probe suite:** expanded `performance/` from 72 to 80 probes
    (adding `any-polymorphic`, `arr-sort-objects`, `exc-try-catch-stack`,
    `num-mod-var`, `class-private-fields`, `arr-from-fill`, `obj-assign-merge`,
    `str-locale-compare`) with all probes at ≤ 2.0x vs Node; on `examples/tsc`,
    cold startup is 10.45x faster than Node (13.4 ms vs 140.3 ms), warm
    incremental rebuilds reach parity (~346–368 ms), and large `--noEmit` on
    TypeNative's own `src/` (79 files, ~149K LOC) improved from 66.7 s to
    7.33 s (2.55x vs Node) with 23/23 byte-for-byte parity.

### Fixed

- **npm CommonJS normalization:** packages now go through the transpiler's full
  CommonJS normalization. Before, a partial rewrite of
  `module.exports.x = function` ran first and blocked it, so `exports.x = value`
  and `module.exports = …` were left untranslated.
- **`Partial<T>` spreads, `null` JSON fields, missing values, operand order &
  `Object.keys` of arrays:**
  - `Partial<T>` of an interface, object alias, or type literal is now its own
    type with every member optional, so spreads and `Object.assign` copy only
    the keys that were set instead of overwriting with zero values.
  - Required `T | null` fields holding `null` now serialize as `null` in
    `JSON.stringify` for object and array types on interfaces and classes.
  - `Map.get` on a missing key and `find` / `findLast` with no match (including
    typed arrays) now read as `undefined` when printed, stored, returned,
    compared with `undefined`, or used with `??`; `console.log` prints missing
    array elements as `undefined`.
  - Operands are evaluated left-to-right via `TnRead` when a variable or
    property may be written by a later call in the same expression.
  - `Object.keys` / `values` / `entries` of an array held as `any` now list its
    indexes and elements.
- **Numeric, exception & compiler-pattern fixes:**
  - Fixed `TnNumber` parsing of hex, binary, and octal (`0x` / `0b` / `0o`)
    strings and numeric enum `__object` map entries boxing as `float64` instead
    of Go `int`.
  - Fixed expression-level struct field write-backs and preserved pointer
    return types in `wrapArrayCallWriteBacks`.
  - Fixed `String(-0)` printing `-0e+0`, fractional assignments (`x = 1.5`)
    truncating on int32-lowered locals, and `throw` inside loops of `try`
    fast-path functions escaping `catch`.
- **Interface adapter variadic forwarding:** fixed `emitInterfaceAdapter` to
  forward variadic parameters with `...` (`args...`) instead of wrapping them in
  a length-1 slice.
- **UTF-16 surrogate pairs in `String.fromCharCode`:** decoded multi-argument,
  spread, and `.apply` `String.fromCharCode` calls through `unicode/utf16.Decode`
  so non-BMP surrogate pairs (e.g. `'\u{1F600}'`) decode accurately.
- **Union-member interface identity & escaping parameter mutations:** kept
  non-discriminated pure-data interface union hierarchies cast via non-literal
  `as Sub` open in `collectOpenObjectTypes()` (fixing `FlowNode` / `FlowLabel`
  narrowing after `while (true)` and `switch`) and treated escaping parameter
  assignments as mutating in `mutatesParameterFields()`.
- **Shared `never[]` empty-slice sentinel identity:** preserved `===` identity
  of shared empty-array sentinels (such as TypeScript's `emptyArray`) across
  typed slice conversions in `TnConvertDynamic`, `TnSliceAs`, and `TnSame` via
  weak-tracked zero-len/zero-cap sentinel slices (`make([]T, 1)[:0:0]`).
- **Typed-nil normalization on dynamic objects:** normalized typed-nil pointers
  and slices in `tnMapSetStr` to `nil` (`undefined`), matching `TnIsNil` and
  preventing unset optional slice fields from serializing as `[]` in
  `JSON.stringify`.
- **Cross-transpilation state isolation:** cleared 27 module-level caches and
  recursion guards (`openObjectTypeNames`, `valueShadowedTypeNames`,
  `topLevelClassNames`, `emittedMethodResults`, `enumMemberGoTypes`, etc.) at
  the start of `transpileToNative` so persistent worker processes do not leak
  state across compilations.
- **Android & iOS builds and runtime OS helpers:**
  - Fixed direct APK builds by shipping a valid default icon PNG and passing
    `--auto-add-overlay` to `aapt2 link`.
  - Fixed iOS `.app` and archive builds by building with `-scheme` instead of
    `-target`, shipping a 1024x1024 opaque default app icon (and scaling user
    icons with `sips`), reporting `xcodebuild` stdout errors, and guarding
    `tnvendor` copies.
  - Fixed `os.totalmem` / `freemem` / `uptime` / `release` / `version` / `type`
    / `machine` on iOS (`sysctl` syscall) and Android (`uname(1)` fallback).

### Removed

- **External `tsparser` Go binary:** deleted `tsparser/` (including its
  `github.com/buke/typescript-go-internal` dependency), `TYPENATIVE_TSPARSER`,
  and the separate parser/checker entrypoints (`src/parse-native.ts`,
  `src/parse-node.ts`, `src/typecheck-node.ts`, `src/main.ts`).

## [0.7.2] - 2026-11-24

### Added

- **MongoDB driver example (`examples/mongodb-driver`):** compiles the official
  `mongodb` 7.9.1 Node.js driver and `bson` 7.3.4 (164 vendored TypeScript
  files) with full typechecking into a single native CLI binary (`25.6 MB`)
  speaking live TCP OP_MSG / OP_QUERY wire protocol. Ships with a bundled local
  wire-protocol mock server, a 13/13 byte-for-byte Node.js parity suite
  (`parity.mjs`), and a 4-workload benchmark (`bench.mjs`: 5.2x faster cold
  `ping`, 4.5x faster end-to-end CRUD, 1.1x faster BSON throughput).
- **Two-argument `Promise#then` and `Promise` channel conversions:**
  `p.then(onFulfilled, onRejected)` now preserves the rejection handler via
  `TnPromiseThen2` / `TnPromiseThenVoid2`, and `convertBetweenGoTypes` adapts
  mismatched `chan T` / `chan interface{}` / `chan struct{}` promise channels
  via `TnPromiseAs` / `TnPromiseConvert` instead of producing nil channels.
- **Symbol-keyed class members:** `get [sym]()`, `[sym]()`, `[sym] = …` and
  `static [sym]`, including `Symbol.for(...)`, exported `unique symbol`
  constants used across modules, and namespace-qualified keys
  (`syntax-symbol-keyed-class-members.ts`). `o[sym]` reads, writes and
  optional-chain calls rewrite to the plain member.
- **Class shapes:** a class may extend a const alias of a class
  (`const B = A as …; class C extends B`), local classes inside functions and
  blocks are hoisted, and `super()` may follow validation inside an `else if`
  chain (a throwing branch needs none)
  (`syntax-class-alias-local-super.ts`).
- **`declare` members:** ambient platform `declare const` globals and inherited
  `declare` class fields are erased instead of emitted as shadowing Go
  declarations, while non-inherited `declare` class fields and user ambient
  globals still emit storage.

### Changed

- **Performance hot paths:**
  - **Async/await, Promises & `for await…of`:** stored fulfilled values in
    buffered (`cap == 1`) promise channels with panic-safe reader re-insertion
    instead of the unbounded global `tnResolved` map; added direct-await sibling
    functions (`name__await`) and `tnYieldMicrotaskFast` (distinguishing
    `TnStartAsync` caller lends from `tnDeliver` resumptions); added
    zero-goroutine settled fast paths in `.then()` and `TnAwaitAll` for
    `await Promise.all(...)`; and avoided per-item `tnLoopStandIn` goroutine
    spawns via `tnRawReceiveAsync` (`async-await` 52.7x slower → 14.9x faster,
    `async-promise-all` 16.4x → 1.3x, `gen-async` 7.5x → 2.4x, `async-als`
    2.7x → 1.1x).
  - **Iterators & generators:** lowered `Iterator.from(...)` helper pipelines
    and single-use stored generators onto synchronous `iter.Seq` helpers
    (`TnSeq*`), and lowered manual `.next()` / `.return()` local generators onto
    `iter.Pull` (`iter-helpers` 10.3x slower → 2.7x faster, `gen-next`
    10.1x → 2.4x).
  - **Dynamic `any` & small `TnMap` storage:** kept small maps (≤ 8 concrete
    keys) in flat `keys` / `vals` slices before promoting to a Go map, added
    concrete non-generic `tnMapGetStr` / `tnMapSetStr` helpers and fast paths in
    `TnGetRef` / `TnGetPeek` / `TnSet` / `TnLength`, and specialized numeric
    dynamic `+` via `TnDynamicAddFloat` (`any-dynamic` 80.8x → 31.3x,
    `any-record-view` 8.4x → 5.7x, `json-any` 3.8x → 3.0x).
  - **WebAssembly calls:** replaced `math.Mod` in `tnWasmToInt32` with
    `TnInt32`, specialized `tnWasmExportFunc` to return concrete typed Go
    functions for common 0/1/2-arg `i32` / `f64` exports, and added concrete
    `*TnMap[string, interface{}]` fast dispatch in typed method dispatchers
    (`wasm-call` 32.7x → 12.9x).
  - **Strings & int32 bitwise loops:** upgraded `tnStrIdxCache` to a 2-way
    set-associative `[1024][2]` cache, added short-string zero-alloc UTF-16
    counting and ASCII loop specialization (`if tnStrASCII(s)`), widened
    `TnInt32`, and unboxed bitwise-only mutable `int32` locals and `Math.imul`
    (`num-hash-imul` 11.6x → 1.5x, `str-unicode` 13.6x → 5.4x, `str-short-scan`
    3.8x → 1.1x, `str-char-scan` 3.5x → 1.3x).
  - **BigInt, EventEmitter & TypedArrays:** hoisted BigInt literals and
    constant shifts, specialized `0n` / LSB / shift / temporary-buffer
    operations (`bigint-arith` 9.7x → 3.0x); widened `TnEventEmitter` inline
    slots from 2 to 4 and routed `TnInvoke` through typed dispatch
    (`events-emit` 8.9x → 3.0x); and replaced `math.Mod` / `math.Frexp` /
    `math.Trunc` and `binary.ByteOrder` interface dispatch in `TypedArray` /
    `DataView` with integer-index and same-type `copy()` fast paths
    (`typed-array` 7.8x → 5.1x, `typed-dataview` 8.5x → 5.3x).

### Fixed

- **Generator `for…of` destructuring deadlock:** `for (const [a, b] of gen)`
  and `for (const _ of gen)` now route through `generatorSeqCall` /
  `lockstepRange` instead of raw channel receives, preventing a deadlock when
  consuming lockstep generators.
- **Generic `super` calls:** `super.map(…)` on a generic override is a parent
  method call, not an `Array#map` call.
- **Abstract classes:** concrete methods are emitted on the abstract class as
  well as copied onto subclasses; abstract members get panic stubs so calls
  through the base type compile.
- **Variadic `super(...args)`** is forwarded to the parent constructor's
  variadic parameters.
- **Interface inheritance through type aliases:** `interface X extends Alias`
  now resolves `Omit<…>` and intersection type aliases (with cycle guards)
  instead of dropping inherited fields.
- **Polymorphic constructors & inherited async/generator methods:** constructor
  interfaces with static members (`{ new (...): T; make(...): T }`) preserve
  `*TnClass` values, static `new this(...)` dispatches polymorphically through
  `TnThis`, `TnCallMember` binds `TnThis` across dynamic member calls, and
  concrete subclasses now properly register copied `async` methods and
  computed `[Symbol.iterator]` / `[Symbol.asyncIterator]` generator methods.
- **Async control flow, optional calls & typed-nil nullish checks:** `return
  expr` inside `try`/`catch` in `async` functions now sets the try-wrapper exit
  flag cleanly; `TnAwait` works inside `async function*` generators; optional
  method calls on nilable Go interfaces (`x?.[sym]()`) emit nil guards; `??=`
  checks `TnIsNil` on `interface{}` slots (handling typed-nil pointers);
  `Pick<ClassName, …>` / plain object literals with getter keys no longer emit
  invalid struct literals; `TnHas` recognizes class getters; `tnConvPlan`
  guards cyclic struct graphs; and dynamic dispatchers cover `EventEmitter`,
  `Stream`/`Socket`, `[]byte`, and `Date`.

## [0.7.1] - 2026-11-19

### Added

- **Generator control flow:** capturing a `yield`'s value
  (`const v = yield x`), `next(value)` (sending a value in), `return(value)`
  (unwinding the generator's `finally` blocks), `throw(err)`, and `yield*`
  delegation to another generator or iterable (`syntax-generator-control.ts`).
  Generators were goroutines feeding a channel, so values only flowed out.
- **Stage 3 decorators:** field, `accessor`, getter/setter and parameter
  decorators alongside the existing method and class decorators, with
  `context.access`, `context.addInitializer` and `Symbol.metadata`, including
  across inheritance (`syntax-decorators-stage3.ts`). Field and accessor
  decorators previously failed the type check
  (`ClassFieldDecoratorContext` / `ClassAccessorDecoratorContext` were not
  declared).
- **`FileHandle` `pull` / `pullSync` / `writer`:** `pull` / `pullSync` yield
  `Uint8Array[]` batches with `start` / `limit` / `chunkSize` / `autoClose`, a
  `signal` on `pull`, stateless transforms (sync or async) with a `null`
  flush, and lazy handle locking; `writer` supports `write` / `writev` /
  `writeSync` / `writevSync` / `end` / `endSync` / `fail`, `using` /
  `await using` disposal, and eager locking
  (`lib-node-fs-filehandle-iter.ts`). Node 26.13 ships these behind
  `--experimental-stream-iter`.
- **`node:zlib/iter` — iterable compression:** sync and async stateful
  transforms (`{ transform }`) — `compressGzip(Sync)` / `decompressGzip(Sync)`
  and the Deflate / Brotli / Zstd variants — with default streaming levels
  (`4` for gzip / deflate, quality `6` for brotli, `3` for zstd),
  `AbortSignal`, `maxOutputLength`, lazy codec linking, and
  `FileHandle.pull` / `pullSync` pipeline support
  (`lib-node-zlib-iter.ts`). Node 26.13 needs `--experimental-stream-iter`.
- **Histogram statistics over HdrHistogram bucketed counts:** `percentileCI` /
  `meanCI` (exact order-statistic and Student-t intervals), `ewma*` /
  `burnRate` (the EWMA over `recordDelta`), `welchTest` / `ksTest` /
  `mannWhitneyTest` / `cohensD` / `cliffsD`, `linearBuckets` / `logBuckets` /
  `qrde` (Harrell-Davis), `diff`, the CBOR v2 `export` / `importHistogram`
  blob format, and `createSlidingWindowHistogram` (lazy time / count-rotated
  windows with chunk timers) (`lib-node-perf-histogram.ts`). Recordings now
  keep HdrHistogram's significant-figures bucketing, so `cdf` / `ccdf` /
  `countAt` / `skewness` / `kurtosis` / `snapshot` / `recordCorrected` /
  `add` / `subtract` answer over bucketed counts instead of a list of raw
  values.
- **`node:test` `'test:interrupted'` and cross-platform SIGINT delivery:** the
  event is emitted when `SIGINT` arrives mid-run — in standalone tests and in
  `run()`'s `TestsStream` — listing the active tests for the `tap` and `spec`
  reporters; `child.kill('SIGINT')` / `process.kill(pid, 'SIGINT')` deliver
  `SIGINT` on Unix and, on Windows, `CTRL_BREAK_EVENT` into the child's
  process group (`CREATE_NEW_PROCESS_GROUP`)
  (`lib-node-test-interrupted.ts`).
- **`node:sqlite` sessions:** `createSession` / `applyChangeset`, emulated
  over SQLite's preupdate hook (the bundled SQLite build has no session
  extension) — wire-compatible binary changesets (`'T'`) and patchsets
  (`'P'`), `filter`, `onConflict`, `close` / `dispose`
  (`lib-node-sqlite-session.ts`).
- **`node:sqlite` virtual tables:** `database.createModule(name, options)`
  (Node 26.11) — `columns` (`INTEGER` / `TEXT` / `REAL` / `BLOB` / `ANY`,
  `hidden`), `rows` (arrays, generators, iterables), `directOnly` and
  `useBigIntArguments`, registered as an eponymous virtual table /
  table-valued function (`lib-node-sqlite-vtab.ts`).
- **`@webviewjs/webview` desktop surface — menus, tray icons, notifications,
  IPC, custom protocols and window controls** on Windows' embedded WebView2
  (native Win32; other platforms, and Windows without the WebView2 runtime,
  still open Chrome, Edge or Chromium as an app window):
  - Window controls: `show`, `hide`, `focus`, `setSize`, `setMinSize`,
    `setMaxSize`, `setPosition`, `center`, `setMaximized`, `setMinimized`,
    `setFullscreen`, `setResizable`, `setDecorations`, `setClosable`,
    `setMaximizable`, `setMinimizable`, `setAlwaysOnTop`,
    `setAlwaysOnBottom`, `setContentProtection`, `setSkipTaskbar`,
    `setEnable`, `startDragging`, `openFileDialog`, and the geometry / state
    getters. In browser app windows they track state only.
  - Menus: `app.setMenu`, `BrowserWindowOptions.menu`, `win.hasMenu` and
    `'custom-menu-click'` — a native Win32 menu bar and popup menus with
    submenus, separators, accelerators and roles.
  - Tray icons: `app.createTrayIcon` and the `TrayIcon` methods with
    `click` / `double-click` events — a native `Shell_NotifyIconW` icon with
    PNG / RGBA icon decoding, tooltips and context menus.
  - Notifications: `new Notification`, `permission`, `requestPermission` and
    `show` / `click` / `close` — Win32 balloon notifications (`osascript` on
    macOS, `notify-send` on Linux).
  - IPC: `view.onIpcMessage` and `view.expose` (sync and async methods,
    static properties) over embedded WebView2 — `window.ipc.postMessage`
    (configurable via `ipcName`) and the `window.__webviewjs__` RPC.
  - Custom protocols: `win.registerProtocol`,
    `WebContext.isCustomProtocolRegistered` and the URI helpers, through
    WebView2's `WebResourceRequested` interception, supporting Fetch
    `Response` and `CustomProtocolResponse`.
  - Webviews: `view.loadUrl`, `loadHtml`, `evaluateScript`, `reload`, `url`,
    `zoom`, `setWebviewVisibility`, `focus` and `dispose` (`loadUrl`,
    `loadHtml`, `evaluateScript` and `reload` throw
    `ERR_WEBVIEW_UNSUPPORTED` in browser app windows).
  - Events: `ready`, `window-close-requested`, `application-close-requested`,
    `custom-menu-click`, and window `close` / `resize` / `move` / `focus` /
    `blur` (a close from the program still skips `close` and
    `window-close-requested`, as in the package).

### Fixed

- **`size` / `length` on a `Set` or `Map` read as a reference:** `undefined`.
  The dynamic-record fast path in reference reads answered a missing data key
  before the collection properties were consulted, so any read whose value
  escapes the expression — a template interpolation, an argument, a field
  chain such as `block.preds.size` — read as undefined while a plain
  comparison still worked. The React Compiler example's build failed its
  `EnterSSA` entry-block invariant on most fixtures because of it. Such reads
  now fall through to `TnGet`, which answers the collection properties.
- **A program's own `assert`:** calls of a declared `assert` were lowered to the
  global assertion's panic statement, so the declaration never ran (its Go
  function was emitted but called from nowhere) and a failed check surfaced as
  `panic: <message>` that a `try` / `catch` could not catch. A function,
  variable, parameter or import named `assert` now shadows the builtin, while
  an unimported global `assert(...)` keeps the statement form.
- **Multiple consumers on a settled promise:** `.then` / `.catch` /
  `.finally` callbacks and `await` on a settled `Promise.resolve(v)` held in a
  variable — a channel has one consumer, so a `.then` registered before
  `await p` never fired (skip the `await`, or build it with `new Promise`).
  Promises now store their settled value and close their channel, so any
  number of `.then` callbacks and `await`s receive it
  (`lib-promise-resolve.ts`).
- **Microtask order:** `await` inside an async function nobody awaits resumed
  synchronously, and `.then` callbacks could run after a later
  `setTimeout(…, 0)`. `await` now yields a microtask tick
  (`tnYieldMicrotask`) so unawaited async functions never resume
  synchronously, and `TnRunMicrotasks` drains `.then` / `.catch` / `.finally`
  callbacks and promise continuations before timers
  (`async-microtask-order.ts`).
- **An array passed through a function-typed value (a callback slot) is now
  shared with the callee:** a function type's array parameters were plain
  slices, so the callee got a copy — its `push` didn't reach the caller (the
  assignment itself compiled: an adapter passed the array's address, but the
  copy remained). A function type's array parameters are now references
  (`*[]T`), matching declared functions, so `push`, `pop`, `length` and
  element writes in the callee reach the caller
  (`semantics-callback-array-sharing.ts`).
- **Generator and async follow-ups:** `for await…of` over a class whose
  `Symbol.iterator` is a generator used the synchronous seq path instead of
  the awaited channel; a generator's `yield` type was inferred from the
  surrounding function rather than the generator being emitted; helpers that
  read a settled promise (`assert.rejects` / `doesNotReject`,
  `util.callbackify`, `Readable.from` over iterables) closed or drained the
  channel directly instead of the settled-value and wake APIs; and emitted Go
  files imported the packages of every registered helper instead of only the
  used ones.

## [0.7.0] - 2026-11-17

### Added

- **`node:ffi`:** the Node 26 module — `dlopen` / `dlclose` / `dlsym`,
  `DynamicLibrary` (`getFunction(s)`, `getSymbol(s)`, `symbols`, `close`,
  `using`), wrappers' `.pointer`, `registerCallback` and friends, the
  `get*` / `set*` memory accessors, `toString` / `toBuffer` /
  `toArrayBuffer`, `export*`, `getRawPointer`, `suffix` and `types`, with
  Node's argument checks and error codes. No cgo: `LoadLibrary` on
  Windows, the vendored `github.com/ebitengine/purego` on Linux / macOS
  (linked only into programs that import `node:ffi`). A JS throw in a
  callback is rethrown once the native call returns; Windows callbacks
  take integer / pointer arguments only. `getCurrentEventLoop` is 🚫 (no
  libuv loop).
- **`node:http`:** connection pooling options on `Agent` (`maxSockets`,
  `maxTotalSockets`, `maxFreeSockets`, `keepAlive`, `keepAliveMsecs`,
  `scheduling`), request trailers (`req.addTrailers` after a streamed
  body, declared or not), `res.statusMessage` and `'checkContinue'` /
  `'checkExpectation'`, and the Node 26.3 `httpValidation` option
  (`'strict'` / `'relaxed'` / `'insecure'`, also `insecureHTTPParser`).
- **`node:http2`:** frame-level session APIs on the vendored
  `golang.org/x/net/http2` — `ping`, `settings`, `goaway`, `altsvc`, the
  server's `'session'` event, `type`, `localSettings` / `remoteSettings` /
  `pendingSettingsAck`, the peer's `'ping'` / `'localSettings'` /
  `'remoteSettings'` / `'goaway'` / `'altsvc'` events, and
  `getPackedSettings` / `getUnpackedSettings`. Sessions run x/net's
  `ServeConn` / `NewClientConn` over a connection split into frames, so the
  session's own frames never land inside one of the library's. Cleartext still uses prior
  knowledge (no HTTP/1.1 `Upgrade: h2c` handshake), as in Node.
- **Streams, events and readline (closing the remaining ❌ rows):**
  `node:stream` backpressure — `highWaterMark` / `readableHighWaterMark` /
  `writableHighWaterMark` (16 KiB or 16 objects by default,
  `get/setDefaultHighWaterMark`), `write()` / `push()` returning `false`
  at the mark, `'drain'` only after a `false` write, `writableNeedDrain`,
  byte-counted `readableLength` / `writableLength`, read-ahead up to the
  mark, and transforms holding their writer while their output is unread,
  so `pipe` / `pipeline` pause a fast source; `compose` with async
  generator functions, source generators and async sink functions;
  `duplexPair` (Node 26.1 semantics); `Readable.toWeb` `type: 'bytes'` /
  `Duplex.toWeb` `readableType`; and
  `readable[Symbol.for('Stream.toAsyncStreamable')]()` (stream/iter
  batches). `node:stream/web`: BYOB readers (`getReader({ mode: 'byob' })`,
  `ReadableStreamBYOBReader`, `read(view, { min })` filling the caller's
  view), byte-stream controllers' `byobRequest` (`view`, `respond`,
  `respondWithNewView`) and `autoAllocateChunkSize`, and transferring
  streams with `structuredClone(stream, { transfer: [stream] })` (others
  throw a `DataCloneError`). `node:events`: an EventEmitter subclass's
  `[Symbol.for('nodejs.rejection')]` / `[captureRejectionSymbol]` method
  handles captured rejections (`captureRejectionSymbol` is exported), and
  a subclass without a constructor passes its options on.
  `node:readline`: terminal-mode line editing (`terminal: true`, or stdin
  and stdout both terminals, in raw mode) — cursor keys, Emacs-style ctrl /
  meta keys, `history` / `historySize` / `removeHistoryDuplicates` with
  prefix search and `'history'` events, a sync or callback `completer` on
  Tab, `line` / `cursor` / `getCursorPos()`, and `write(data, key)`.
- **`node:crypto` keys beyond Go's standard library:** encrypted private
  keys (PKCS#8 PBES2 with PBKDF2 + AES-CBC / 3DES, the legacy `DEK-Info`
  PEM headers) and encrypted export (`cipher` / `passphrase`, PEM or DER);
  `rsa-pss` (with its hash, MGF1 hash and salt length), `dsa` and `dh`
  key types in PKCS#8 / SPKI, `ed448` / `x448` (signing, ECDH, JWK) and
  `secp256k1` (`createECDH`, ECDSA, JWK). Ed448 / X448 come from the
  vendored `cloudflare/circl`, secp256k1 from `decred/dcrd` (both pure Go),
  linked only into programs that read key data or may generate such keys.
  `crypto.Certificate` (`verifySpkac` / `exportChallenge` /
  `exportPublicKey`) and `crypto.parsePKCS12(bundle, { passphrase })` —
  Node 26's `{ privateKey, certificate, additionalCertificates }` — on the
  vendored `go-pkcs12`, linked only by `parsePKCS12` and `pfx` options.
- **`node:crypto` MACs and ciphers:** `createMac` gains `gmac`,
  `poly1305`, `siphash` (64- / 128-bit), `blake2bmac` and `blake2smac`
  (output length, salt, personalization), and `getCiphers` gains AES-SIV
  and AES-GCM-SIV (`aes-128/192/256-siv`, `aes-128/192/256-gcm-siv`), all
  in pure Go (S2V / CMAC, POLYVAL over GHASH's field).
- **`node:tls` PFX, passphrases and sessions:** `pfx` (a Buffer or
  `{ buf, passphrase }` entries) and `passphrase`-protected keys for
  servers, clients and secure contexts; session resumption through the
  `session` option, `'newSession'` / `'resumeSession'` events,
  `getSession()` and `isSessionReused()`; and `tls.rootCertificates`,
  Node's 118-certificate Mozilla bundle (linked only when read).
- **`Temporal`:** the Node 26 global — `Instant`, `ZonedDateTime`,
  `PlainDate`, `PlainTime`, `PlainDateTime`, `PlainYearMonth`,
  `PlainMonthDay`, `Duration` and `Now` — on Go's `time` and embedded
  tzdata (the ISO 8601 calendar). Parsing (RFC 9557 / ISO 8601, extended
  years, basic format, offsets, `[tz]` and `[u-ca]` annotations, duration
  strings with fractional hours and minutes), `with`, `add` / `subtract`,
  `until` / `since`, `round` / `total` with all nine rounding modes,
  `relativeTo`, DST gap / overlap disambiguation, `getTimeZoneTransition`
  and the `toString` options. `Temporal.Now.timeZoneId()` reads `TZ`, the
  `/etc/localtime` link or the Windows registry (`TimeZoneKeyName`, mapped
  to IANA). Named zones embed `time/tzdata` (+~450 KB, only in programs
  that use Temporal); non-ISO calendars throw a `RangeError`, and
  `toLocaleString` uses a fixed en-US format. `fs.Stats` gains
  `atimeInstant` / `mtimeInstant` / `ctimeInstant` / `birthtimeInstant`
  and `Date.prototype.toTemporalInstant` exists.
- **`Intl`:** `NumberFormat` (decimal / percent / currency / unit styles,
  compact / scientific / engineering notation, significant and fraction
  digits, rounding modes and increments, `signDisplay`, `formatToParts`,
  `formatRange`), `DateTimeFormat` (`dateStyle` / `timeStyle`, option bags,
  IANA and offset time zones with `time/tzdata` embedded, hour cycles, zone
  names, `formatToParts`, `formatRange`), `Collator`, `PluralRules`,
  `ListFormat`, `RelativeTimeFormat`, `Segmenter` (UAX #29 graphemes, words
  and sentences), `DisplayNames`, `Locale`, `getCanonicalLocales` and
  `supportedValuesOf`. Patterns, symbols and names are captured from Node's
  own ICU by `npm run gen:intl` for 32 locales (en, en-GB, en-IN, de, fr, es,
  es-MX, it, pt-BR, pt-PT, nl, sv, da, nb, fi, pl, cs, ru, uk, tr, el, ja,
  zh, zh-Hant, ko, ar, he, hi, id, th, vi); other regions use their
  language's data, and unknown languages the default locale's. Language
  tags, plural rules, collation and locale case mapping run on
  `golang.org/x/text`, now vendored in `govendor/` (it replaces the copy
  `String.normalize` took from GOROOT).
- **Locale-aware `toLocale*`:** `Number` / `BigInt` / `Date` / `Array`
  `toLocaleString`, `toLocaleDateString` / `toLocaleTimeString` and
  `localeCompare` with a locale or options go through `Intl`;
  `toLocaleUpperCase` / `toLocaleLowerCase` apply Turkish, Azeri and
  Lithuanian casing. Without locales they use the system locale (`LC_ALL` /
  `LANG`, the Windows user locale), as Node does.
- **Mixin factories as function declarations:** `function Tagged(superClass:
  typeof Base) { return class extends superClass {…} }` works like the arrow
  form, and a function returning a subclass of a known class
  (`function make() { return class extends Base {…} }`) becomes a class of its
  own (`syntax-mixins.ts`). A generic constraint or `class extends f()`
  still isn't lowered.

- **WebAssembly and `node:wasi`:** the `WebAssembly` global (`validate`,
  `compile`, `instantiate`, `Module`, `Instance`, `Memory`, `Global`, the
  `Module` descriptors and `CompileError` / `LinkError` / `RuntimeError`) and
  `node:wasi`'s `WASI` (preview1: args, env, preopens, stdio, `start` /
  `initialize`). Both run on [wazero](https://github.com/tetratelabs/wazero),
  a pure-Go runtime vendored in `govendor/`, so there is still no cgo and
  cross-compiling still works. JS functions can be imports, and memories,
  globals and functions can be shared between instances.
- **Plain objects with Map-like keys:** an object's own function property
  named like a Map method (`exports.add(…)`, `handlers.get(…)`) calls that
  function, and a `Record`'s `.size` reads its `size` key (not an entry count).
  `x instanceof ns.Class` works for Node classes reached through a namespace.
- **ES2025 / ES2026 built-ins:** `Math.f16round`, `Array.fromAsync`,
  `Iterator.concat`, `Map` / `WeakMap` `getOrInsert` /
  `getOrInsertComputed`, `RegExp.escape` and the `d` flag (`hasIndices`,
  `indices`), `Error.isError`, `DOMException` / `QuotaExceededError` (AbortSignal
  reasons are DOMExceptions), `Reflect.construct`, `Float16Array`,
  `BigInt64Array` / `BigUint64Array`, `DataView` `get` / `setFloat16`,
  `ArrayBuffer` `transfer`, and `Uint8Array` `toHex` / `fromHex` /
  `setFromBase64` / `setFromHex` with the base64 options (strict decoding).
- **Resizable and detached `ArrayBuffer`s (ES2024):** `new ArrayBuffer(n,
  { maxByteLength })`, `resize`, `resizable`, `maxByteLength`, `detached`, and
  growable `SharedArrayBuffer`s (`grow`, `growable`). Typed arrays and
  DataViews made without a length track the buffer's size, fixed-length ones
  go out of bounds when it shrinks below them, and `transfer` /
  `transferToFixedLength` now detach the source (its views read as empty,
  their methods throw a `TypeError`). A buffer is still a Go `[]byte`: its
  state lives beside it, so programs that don't resize or transfer don't pay
  for it. A typed array's `buffer` / `byteOffset` are now the `ArrayBuffer`
  it views and its offset in it.
- **Well-known symbols on classes:** `async *[Symbol.asyncIterator]()` for
  `for await`, `[Symbol.toPrimitive](hint)`, a `[Symbol.toStringTag]` getter,
  a static `[Symbol.hasInstance]`, and `[util.inspect.custom]()`.
- **Locale-aware strings:** a bare `a.localeCompare(b)` follows a light
  approximation of the root collation (base letters, then accents, then
  case), so programs that only sort don't link the collation tables; with a
  locale or options it is `Intl.Collator`'s (see `Intl` above).
- **Node 25 / 26 APIs:** `fs` `glob` / `globSync` / `fs/promises` `glob`,
  `statfs`, `openAsBlob(Sync)`, the `readFile` `buffer` option and `signal`
  on `stat`; `process.ref` / `unref`, `execve` and the uncaught exception
  capture callbacks; `require()` of modules through `createRequire`,
  `module.findPackageJSON` and Node 26's `builtinModules`; `v8` heap space
  and code statistics; `util` `getCallSites`, `isPartialDeepStrictEqual`,
  `markPromiseAsHandled`, `MIMEType.parse` and hex colours in `styleText`;
  printf-style and function messages in `assert`, and
  `assert.partialDeepStrictEqual`; legacy `url.parse` / `url.resolve`;
  `crypto.randomUUIDv7` and `createMac` (HMAC, KMAC, AES-CMAC); histogram
  statistics; symbol event names and `EventEmitterAsyncResource`; real
  `executionAsyncId` / `triggerAsyncId` and `createHook` callbacks;
  `Buffer.stringLength`, `buffer.isLatin1`, `blob.textStream()`, an `end` for
  `buf.indexOf` / `includes` and `Buffer.poolSize`; `tty.ReadStream` /
  `WriteStream`; `http` `writeInformation`, `req.signal`, header checks and
  WebSocket masking; `node:test` `t.log`, `getTestContext`, tags and mock
  call assertions; `node:sqlite` `Database` / `Statement` and statement
  `close` / `stat` / `resetStats`.
- **Web globals:** `navigator`, `CustomEvent`, `ErrorEvent`, `Storage`,
  `sessionStorage` and a file-backed `localStorage` (`TN_LOCALSTORAGE_FILE`).
- **WebSocket (client):** the WHATWG `WebSocket` global over `net` / `tls`
  (RFC 6455), as Node's: the handshake, subprotocols and custom `headers`,
  text and binary messages (`Blob`, or `ArrayBuffer` via `binaryType`),
  `bufferedAmount`, pings answered with pongs, and the close handshake
  (client- and server-initiated) with undici's constructor, `send` and `close`
  errors; plus the `MessageEvent` / `CloseEvent` globals.
- **`URLPattern`** (global and `node:url`): string / init inputs, base URLs,
  named groups, wildcards, custom regexps, `ignoreCase`, and the component
  `groups` of `exec`.
- **`util.debounce` / `util.throttle`:** callable functions with `cancel` /
  `flush` / `ref` / `unref` (and `hasImmediateCapacity` on a throttle), over
  the event loop's timers.
- **ZIP archives (Node 26.8):** `ZipEntry` (`create(Sync)` / `createStream` /
  `createSymlink` / `read`, `content(Sync)` / `contentIterator`),
  `ZipBuffer`, `ZipFile` (`open(Sync)`, `get` / `add` / `delete` /
  `compact` / `stream`), `createZipArchive(Sync)`, `zipFiles` and
  `get` / `setMaxZipContentSize`. Archives are written byte for byte as
  Node writes them (`lib/internal/zip`'s layout: local headers, Zip64
  extras for streamed or oversized members, data descriptors), entries take
  Buffer / TypedArray / ArrayBuffer / DataView (as Node does), and
  `method: 'zstd'` compresses with the Zstd codecs.
- **Zstd codecs (Node 26.8):** `zstdCompress(Sync)` / `zstdDecompress(Sync)`
  (callback and promisified forms), `createZstdCompress` /
  `createZstdDecompress` and the `ZSTD_*` constants, on the vendored
  `klauspost/compress` (pure Go, only linked into programs that use it).
  Frames interoperate with Node's libzstd ones; decoder errors carry libzstd's
  codes (`ZSTD_error_prefix_unknown`, `ZSTD_error_corruption_detected`, …),
  and bytes after the last complete frame are ignored as libzstd ignores them.
- **`node:wasi` version `'unstable'`:** the legacy ABI's import module name
  (the same WASI functions under `wasi_unstable`, linked by wazero's
  function exporter), and `WebAssembly.compileStreaming` /
  `instantiateStreaming`: a `Response` (or a promise of one) whose MIME
  type is `application/wasm` is read and compiled, with Node's errors for
  non-`Response` sources and wrong MIME types.
- **`node:sea` assets:** a `--sea-config <file>` build embeds the config's
  assets (`{ assets: { key: path } }`, paths relative to the config) into
  the binary, and `sea.getAsset` / `sea.getRawAsset` / `sea.getAssetAsBlob`
  read them back; without a config the getters throw
  `ERR_SINGLE_EXECUTABLE_APPLICATION_ASSET_NOT_FOUND`, as Node's without an
  asset blob.
- **The `windowsHandle` stream option** of `fs.createReadStream` /
  `createWriteStream`: a Windows HANDLE (bigint) the stream reads or writes
  through, converted into a file at construction as Node's `_open_osfhandle`
  does; a non-bigint is a `TypeError` and an unusable handle `EBADF`,
  thrown before the path is opened.
- **`node:test` randomized runs:** `--test-randomize` /
  `--test-random-seed` (and run()'s `randomize` / `randomSeed` options)
  run each parent's siblings in a seeded random order — Node's Mulberry32
  pick among those still waiting — with the seed reported before the summary;
  `--test-coverage-include-all` lists the working directory's source files
  that never ran in the coverage report (their whole file uncovered), and
  `t.log` emits a `test:log` event on run()'s TestsStream.
- **IPC handle passing** (`send(msg, socket)`, `serialization: 'advanced'`):
  a `net.Socket` travels with the message to a forked child, a cluster worker
  or the parent and arrives as the second `'message'` argument, live to the
  real peer with its addresses, and the sender's own copy goes silent as in
  Node. It is a relay, not descriptor passing: the sender keeps the
  connection and relays its bytes over the IPC link, so it must stay alive.
  Half-closes, destroys and the socket's addresses propagate.
- **`cluster` `SCHED_NONE`:** with `cluster.schedulingPolicy = cluster.SCHED_NONE`
  (writable now) a worker binds the port itself with `SO_REUSEPORT` on Unix,
  where the kernel balances the connections (on Windows `SO_REUSEADDR` lets
  the workers bind, without balancing); the primary still hears
  `'listening'` with the port. `exclusive: true`
  listeners bind directly, and dgram sockets with `reuseAddr` share a port.
- **`child_process` `stdio` arrays:** entries past stderr are `ExtraFiles`
  (fds 3, 4, …), readable as `child.stdio[3+n]`; Windows, where `os/exec`
  has no `ExtraFiles`, serves each entry a named pipe the child opens as a
  real file, so `fs.writeSync(3, …)` reaches the parent synchronously.
- **`process.permission`:** `has` / `drop` under `--permission` (from
  `NODE_OPTIONS`, with Node's quoting): fs read / write grants matched on
  resolved paths at directory boundaries (`..` can't escape a grant),
  child process, worker, net, addon and WASI grants. Enforced with Node's
  `ERR_ACCESS_DENIED` (`permission`, `resource`) by the fs calls,
  `process.chdir`, child_process, workers, `net` and `dgram`;
  `process.permission` is `undefined` without the flag, as in Node.
- **`worker_threads` port transfer, `resourceLimits` and `stdout` /
  `stderr: true`:** transferred `MessagePort`s relay over the worker link
  (both ways, close propagates), a worker's heap limit ends it with
  `ERR_WORKER_OUT_OF_MEMORY` and `stackSizeMb` caps goroutine stacks, and a
  worker's output is readable on `worker.stdout` / `worker.stderr`.
- **`dgram` source-specific membership:** `addSourceSpecificMembership` /
  `dropSourceSpecificMembership` on Linux, macOS, the BSDs and Windows
  (`IP_ADD_SOURCE_MEMBERSHIP` / `MCAST_JOIN_SOURCE_GROUP`), with Node's
  errors and the unbound-socket bind.
- **25 more performance probes** in `performance/`: object dictionaries,
  `Object.keys` / `entries` / `for…in`, spread and destructuring, optional
  chaining, Map iteration and number keys, array slicing and `for…of`, string
  methods, string `switch`, non-ASCII strings, `typeof` / `instanceof`
  narrowing, accessors, rest / spread arguments and `.call` / `.bind`,
  generator `.next()`, `Promise.all` / `.then`, regex callbacks, `JSON.parse`
  into `any`, `Math.imul` hashing, `bigint`, `Date`, typed arrays, `Buffer` /
  base64 / `TextEncoder`, iterator helpers and WebAssembly calls.
  `scripts/performance.mjs` now builds each probe in its own temp directory,
  so a perf run no longer clashes with a conformance run over `dist/`.

### Changed

- `process.version` reports Node 26 (`v26.0.0`).
- Removed, as in Node 25: `fs.F_OK` / `R_OK` / `W_OK` / `X_OK` (use
  `fs.constants`) and the `recursive` option of `rmdir`.
- `assert.strictEqual` follows a custom message with the comparison, as
  Node 26 does.
- `concat` on an `any` value spreads a typed array argument instead of
  nesting it.

- **`Record<string, any>` views of `any` objects:** taking the view no longer
  lists, sorts and scans the object's keys each time. They are listed the
  first time something needs them (`Object.keys`, `for…in`, a delete, a new
  key), so a record read only by key costs one allocation. The
  `any-record-view` probe goes from 263 ms to 96.5 ms. A key added through
  the `any` object before the view's keys are first listed now shows up in
  them, as in JS.
- **`push` regression fixed:** since 0.6.1, a single-value `arr.push(v)` was
  `arr = TnPush(arr, v)`, which stored the whole slice, with a GC write
  barrier, on every push. A push onto a variable or field is now
  `TnPushTo(&arr, v)`, which keeps the 2x growth and stores the slice only
  when it grows. `arr-push-index` goes from 105 ms back to 49.2 ms (it was
  56 ms before the regression). The new probe `arr-push-local` measures
  pushes into short local and field arrays.

### Fixed

- **A typed promise awaited through an unknown-typed value settled with the
  loop stopped:** `await somePromiseAsUnknown` (a `Promise<T>` behind an
  `unknown` / `any` slot) received from the channel with a raw receive, so
  a rejection resolved as `undefined` instead of throwing, and an
  asynchronous settle could deadlock the loop (`Promise.all`'s helper had
  the same receive). Both now settle with the recorded rejection and keep
  the loop running while they wait.
- **A spread array literal used as a statement emitted invalid Go:** a void
  arrow's body like `use(() => [...arr])` or a bare ``[...arr];``
  statement became a bare `append(...)`, which Go rejects as unused.

- **The self-hosted compiler's contextual typing is back, so
  `npm run bootstrap:check` holds again.** `Array.prototype.slice` / `indexOf`
  on a dynamic array (the AST's node lists) now dereference the parser's
  slice reference, which had made every callback parameter list look empty in
  the native build (`TnSlice` / `TnIndexOf`), and the handler tables and the
  compiler's own array/object callbacks are explicitly typed. The Temporal
  helper also self-compiles now, so `npm run build:native` works again.
- **`navigator.language` no longer reports `C`:** a `LANG` / `LC_ALL` of
  `C.UTF-8` (Git Bash's default) passed the C-locale check before its codeset
  suffix was stripped, so the language was the one-letter `C`. The codeset is
  stripped first, and `C` / `POSIX` fall through to `en-US`
  (`lib-web-globals-node26.ts`).
- **`??` on an array reference no longer turns null into an empty array:** a
  `RegExp.exec` miss or a `T[] | null` result used to be boxed as `&slice`,
  a non-nil `*[]T`, so `a ?? b` picked the null value. Boxing an array value
  into an array-reference slot now goes through `TnSlicePtr`, which keeps a
  nil slice nil (`lib-nullish-array-ref.ts`). This also lets the
  self-hosted compiler keep its concise `exec(...) ?? exec(...)` in
  `pushStatement`, and the bootstrap fixpoint still holds.
- **A push on an array a container returns reaches the container:**
  `m.get(k)!.push(x)`, `m.getOrInsert(k, v).push(x)` and
  `m.getOrInsertComputed(k, fn).push(x)` now append through the stored
  reference instead of a local copy (`semantics-container-array-push.ts`).
  Local aliases of Map / Record elements and array fields share the
  reference too, and an `any[]` passed to a function is shared with the
  callee (`semantics-any-array-param.ts`). The same lowering covers a
  generic helper returning `V` bound to an array and an Array subclass's
  `push` (through its `TnItems()` reference), which also unbreaks the
  react-compiler example build.
- **Optional access on a missed match:** `re.exec(s)?.[i]` is `undefined`
  when there is no match (the Go value is a nil `[]string`), not `''`, so a
  following `??` applies. It is also typed as nullable, so a variable holds
  the boxed value (`lib-nullish-array-ref.ts`).
- **Key order of an `any`-typed object literal:** `const o: any = { b: 1, a: 2 }`
  now keeps the source order in `Object.keys`, `for…in`, `Object.entries`,
  spread and `JSON.stringify` (it became a Go map, whose keys come out
  sorted) (`semantics-any-literal-key-order.ts`).
- **A missing key of a `Record` / `Map` of primitives reads `undefined`:**
  `rec[k] === undefined` and `map.get(k) === undefined` test key presence,
  not the value type's zero value (`semantics-record-missing-key.ts`).
- **`x?.m()` on an `any` value with a primitive result:** a nullish receiver
  gives `undefined` (so `?? fallback` applies and `=== undefined` holds)
  instead of the type's zero value (`semantics-optional-any-call.ts`).
- **`arr?.length` on an absent array is `undefined`:** a nil array is not a
  zero-length array, so `?? fallback` applies; a set-but-empty array reads
  `0` (`semantics-optional-array-length.ts`).
- **An array read from an `any` object and pushed through an alias reaches
  the object:** `const l = o.list; l.push(x)` and `const l: any = o.list`
  share the object's array, as JS arrays do (`semantics-any-array-alias.ts`).
- **Bigint–number loose comparisons:** `5n == 5`, `5n == '5'` and
  `false == 0n` compare by value through dynamic values; `===` stays false
  (different types), and the relational operators compare exactly, with NaN
  never ordered (`semantics-bigint-loose-ops.ts`).
- **Destructuring past the end of an array is `undefined`** (the binding got
  the element type's zero value); a default still fills a missing element
  (`semantics-destructure-past-end.ts`).

## [0.6.2] - 2026-11-15

### Fixed

- **Self-hosted native build:** `npm run build:native` failed with `cannot use
  typedClass (variable of type bool) as string value`. The transpiler typed
  `a && b` by its left operand, so a getter-lookup helper written as
  `leftGoType?.startsWith('*') && leftGoType.slice(1)` became a `bool` in the
  Go build. It is now written as a ternary that yields a string or
  `undefined`.
- **`replace` with an inline `new RegExp(…, 'g')`:** only the first match was
  replaced, because the `g` flag was only seen on a regex literal or a
  `RegExp` read from a variable. Flags written out in `new RegExp(p, 'flags')`
  are now read at compile time, and any other `RegExp` expression (a call's
  result, flags computed at run time) is evaluated once and its `g` flag
  tested at run time. The self-hosted compiler relied on this to map string
  enums to `string` in `tnCallValueTyped`, so its build of
  examples/react-compiler failed with `duplicate case func(string,
  MemoizationLevel) MemoizationLevel in type switch`.

### Changed

- **tsparser:** `github.com/go-json-experiment/json` bumped to v1.27.2.

## [0.6.1] - 2026-11-15

### Changed

- **examples/react-compiler: faster than Node at 64 KB.** The React Compiler
  now runs a 64 KB component file in 615 ms vs Node's 1,030 ms (1.7x faster;
  it was 3.5x slower), and per call is 3.5x faster (100 vs 349 ms). Plain
  functions assigned to `NodePath.prototype` declare `this: NodePath`; that
  now types `__this` as the class, so Babel's per-node path maintenance
  (`visit`, `setScope`, `setContext`, `parentPath` walks) is direct field
  access instead of dynamic plan lookups. Dynamic calls of the program's own
  function types go through a generated `tnCallValueTyped` case per Go func
  type (no `reflect.Value.Call`), and optional calls to prototype methods
  added at run time are guarded dynamic calls. For large files the example
  compiles independent top-level functions in parallel worker processes and
  joins their output; under Node each worker re-imports the compiler, while a
  TypeNative worker starts from the compiled binary.
- **Iterating class iterators through dynamic values:** `TnToArray` (used by
  spread, `Array.from`, destructuring and `for…of` on a dynamically typed
  value) recognizes a class's generator push form directly
  (`Symbol_iterator__seq`) and iterates it in place instead of finding
  `*[Symbol.iterator]()` through reflection, calling it and draining its
  channel on a goroutine. An interface-yield channel method also gets a direct
  type assertion. This is what Angular's `OpList` hit through an op's dynamic
  `handlerOps` / `trackByOps` fields; angular-templates' 64 KB run fell from
  about 600 ms to 305 ms (now 1.2x faster than Node), and per-call latency is
  4.4x Node's (50 vs 219 ms).
- **yaml-cli throughput:** `yaml --json` on a large, plain stream is split
  before the `---` lines that start its documents, and up to six worker
  processes compose runs of them and print their JSON arrays, which the main
  process joins. Directives, errors, warnings, CR line endings and
  collection-valued keys fall back to the normal `cli()` path (the example
  runs under Node too). On the 10 MB benchmark the complete process run is
  now 754 ms vs Node's 851 ms (median, 1.1x); the single-process path also
  got faster.
- **Object conversions and dynamic writes:** conversion identity holds one
  weak pointer per conversion, sweeps dead entries in batches and keeps a
  recent cache; a fresh local object converted once is copied without an
  identity entry (`TnAsCopy`), and a conversion between two statically known
  struct types is emitted as a struct literal. `Object.assign({ defaults },
  typedSource)` sets the target's fields directly instead of through
  reflection, `obj[key] = v` on a plain object skips reflection
  (`TnSetProp`), and `s += chunk` for an untyped chunk appends in place
  instead of copying the whole string.
- **List building:** a single-value `push` grows the backing slice by 2x
  (`TnPush`) rather than Go's 1.25x, whose repeated copies add up to about
  five times a long list's final memory.
- **marked-cli throughput:** large markdown documents are parsed in up to six
  worker processes, one contiguous run of top-level sections each, with a
  sequential fallback (small inputs, reference link definitions, raw HTML
  blocks, CRLF, `--tokens`). On the example's 10 MB benchmark the complete
  process run is now 1.2x faster than Node (512 ms vs 596 ms); parity stays
  2,859/2,859. The single-process parse also got faster: `[...s].length` /
  `[...s][i]` / `[...s].at(i)` no longer build rune arrays, truthiness-only
  `re.exec` runs `re.test`, nullable regex results box only on a match, greedy
  `[^x]+` runs use `IndexByte`, and the long-string ASCII cache and regex
  replacement builders no longer allocate per token.

### Fixed

- **process.stdin:** `TnStdin` sets its `_stdinRef` hook through `setHook`
  again after the lazy emitter/hook state change; reading stdin no longer
  panics with `assignment to entry in nil map`.
- **events.errorMonitor:** with only the two inline listeners, an `'error'`
  event calls an `errorMonitor` listener before the error listeners again (the
  lazy listener path skipped it, so the conformance probe saw `handler` first).

## [0.6.0] - 2026-11-13

The React Compiler itself (`babel-plugin-react-compiler` + Babel + zod, ~470 vendored files)
compiles React components and hooks to their auto-memoized form, natively, and an
OpenAI-compatible chat client streams answers token by token. Getting there drove the round's
transpiler fixes: JS object identity and callee write-back across Go conversions, one
backtracking regex VM with JS semantics for every pattern, and module initialization in the
import graph's evaluation order. TypeNative now requires Node.js 26. A `--profile` flag
and two rounds of hot-path fixes (bitwise and `%` arithmetic, generators, Map / Set deletes,
class dispatch, async functions and `JSON.parse`) narrow the gap with Node on the large
examples: react-compiler runs 26% faster at 64 KB and angular-templates 17% faster.

### Added

- **`--profile`:** the built program writes a CPU profile (`runtime/pprof`) to
  `$TYPENATIVE_CPUPROFILE` (default `cpu.pprof`) when it exits, on every exit
  path, for `go tool pprof`
- **Performance probes:** `num-bitwise`, `num-mod-int`, `map-delete`,
  `gen-for-of`, `str-short-scan`, `str-concat-plus`, `regex-site`,
  `events-emit`, `async-await` and `exc-throw-rare`, covering what the large
  examples stress; `performance/README.md` lists each fixed and open cause
- **examples/react-compiler:** the React Compiler (`babel-plugin-react-compiler` + Babel 7.29 parser/traverse/generator + zod 4, ~470 vendored files) compiling
  React components and hooks to their auto-memoized form, natively. The build
  drove a series of transpiler and runtime fixes (below); every fixture in
  `parity.mjs` — components, hooks, the compiler's pragmas, JSX outlining,
  TypeScript syntax and the error paths — now matches Node byte for byte,
  output, `// CompileSuccess` counts and error code frames included, and
  `bench.mjs` reports per-call latency and scaling
- **JS object and array identity across Go conversions:** converting one
  object to another struct type gives the same converted object every time
  (Set / Map keys and `===` find it), and union and intersection members are
  views of the same memory; arrays stay shared through any-typed fields,
  getters, dynamic calls and `splice`; a callee's changes to a converted
  argument — an array, a Map or Set, an object's fields, through an
  override too — are written back to the caller's; `slice` copies
- **JS semantics at the edges:** object-literal getters stay live (also when
  a function returns the literal as `{ value: T }`); `Object.prototype`
  methods read as values (`const toString = {}.toString`) run through
  `call` / `apply`; default parameters apply to an explicit or forwarded
  `undefined`; `null` stays apart from `undefined` where a function tests
  both; Map misses and unset optional enum fields fall back with `??`; keys
  written as `undefined` are own keys for `Object.keys`; `x.at(i)` and
  `?.push` work on arrays held as any
- **Regex `v` flag (`unicodeSets`):** the backtracking VM now reads v-flag
  class set expressions: subtraction (`[\p{L}--[aeiou]]`), intersection
  (`[\p{Lu}&&[A-F]]`), nested and negated classes, and `\q{…}` strings, which
  are tried longest first. With `i`, each operand is case-folded before the set
  operation, as in JS. `v` implies unicode mode, and `re.unicodeSets` reports
  the flag. Until now these patterns went to RE2, which misread the class and
  matched the wrong text. Properties of strings (`\p{RGI_Emoji}`) aren't
  supported.
- **examples/openai-chat:** a chat client for any OpenAI-compatible
  `/v1/chat/completions` API. Answers stream into the terminal token by token:
  `fetch` with a streaming response body (`response.body.getReader()`),
  hand-parsed server-sent events (`data:` lines, `[DONE]`, ignored keep-alive
  comments), an `AbortController` timeout, Ctrl+C aborting the answer in flight,
  and a `for await` readline REPL with `/clear` and `/system`. Targets the free
  OpenRouter API by default (`google/gemma-4-31b-it:free`), and OpenAI, Ollama
  or any other compatible server through `--base-url`. `bench.mjs` stands up a
  local mock SSE API, checks Node and TypeNative stdout byte for byte, then
  times full one-shot runs (1.2x faster per answer, 716 vs 875 ms median — both
  runtimes mostly wait on the mock's paced chunks). The example works around
  two catch-block sharp edges (`return`/`continue` inside `catch` compiles
  wrong or not at all), documented in its README
- **conformance:** `lib-regex-engine`, `lib-string-long-slices` and
  `semantics-dynamic-field-access`, with expected values checked against Node

### Changed

- **Node 26 and ES2025:** TypeNative now requires Node.js 26 or newer
  (`engines`), and CI runs on Node 26. Scaffolded projects (`--new`) and the
  default type-check (no `tsconfig.json`) target `es2025` instead of `es2020`,
  so target-gated syntax such as the regex `v` flag, regex modifiers and
  duplicate named groups type-checks. `useDefineForClassFields: false` is set
  alongside it to keep TypeScript's classic field order (parameter properties
  before field initializers), which is what TypeNative compiles. Existing
  projects that keep `target: es2020` are unaffected.
- **Regex engine:** every `TnRegex` now runs on one backtracking VM with JS
  semantics (`src/regex_vm.ts`), replacing the closure-based backtracker and RE2
  as the first choice. Programs compile lazily and once per pattern and flags. A
  match allocates only its result, and first-byte sets, literal prefixes and
  anchors reject most calls without running anything. RE2 stays as a fallback
  for patterns it can run that exhaust the VM's step budget, so those keep their
  linear-time guarantee. Regex literals used inline get the same engine; only
  Node built-ins' arguments and `/(?<name>…)/.exec(s)` stay on plain RE2
- **Dynamic values:** property reads and writes on objects held as any go through
  plans cached per type and key instead of reflection; a read consumed on the
  spot doesn't box its value; `obj.list.push(x)` appends in place instead of
  converting the array on every push; object-type conversions are compiled per
  pair of types; `Object.assign` between objects uses the same plans; `switch`
  on a dynamic value over string literals is a Go string switch
- **Strings:** long strings grown with `+=` on a dynamic value are amortized;
  short ASCII strings need no code-point index
- **Performance:** on 10 MB of input, examples/marked-cli went from 5.5x to 1.6x
  slower than Node and examples/yaml-cli from 3.8x to 1.9x (the native binary
  now finishes first up to about 1–2 MB per run), and marked's ReDoS inputs from
  over 72 s to 4.7 s in total
- **Hot paths:** bitwise operators no longer call `math.Mod` (`TnInt32`
  converts in-range values directly, literal operands fold, nested bitwise
  expressions stay int32); `%` on integers is an `int64` remainder; a sync
  generator iterated by `for…of` runs as a Go range function instead of a
  goroutine in lockstep (break and throw keep JS's `finally` / `catch`
  semantics); `Map` / `Set` deletes are O(1) and key handling takes no
  reflection; `s = s + …` appends in place like `s += …`; `charCodeAt` over
  short strings no longer rescans the string; `toFixed` skips exact
  1100-digit formatting except on ties; any-typed objects read their map
  first; `Record<string, any>` views of an any object share its map;
  common listener shapes are called without reflection; regex literals
  share their compiled program per site. Probe medians: bitwise 2160 →
  129 ms, `%` loops 4527 → 162 ms, generators 1843 → 12 ms (now 4.4x faster
  than Node), `Set` churn 1556 → 97 ms. examples/react-compiler at 64 KB
  runs 26% faster (7.5 s → 5.6 s, interleaved against the previous build)
- **Dispatch, async and JSON hot paths:** a generator method called on a
  value typed as a base class or interface (`unit.ops()`) runs its push form
  through `TnCallSeq_<m>`, lazily as JS does (it used to collect every value
  before the loop ran), and spread / `Array.from` of a generator collect its
  push form into a typed slice; a method call through a class or interface
  hierarchy whose implementations share a signature goes through a typed
  dispatcher, without boxing; async functions that never wait on anything
  pending run on the caller's goroutine, and settling a promise no longer
  allocates when nobody waits; `JSON.parse(text) as T[]` decodes straight
  into `T` when the text matches it; `for` loop counters and bitwise-result
  consts are Go integers. Probe medians: `async-await` 1985 → 201 ms,
  `class-dispatch` 709 → 124 ms, `json-roundtrip` 347 → 97 ms, `num-bitwise`
  128 → 114 ms; examples/angular-templates at 64 KB runs 17% faster (721 →
  601 ms, interleaved against the previous build)

### Fixed

- **`null` is not `undefined`:** `typeof null` is `"object"` (it gave
  `"undefined"`), `String(null)` and `null` in `+` / template strings give
  `"null"` (`String(null)` printed `<nil>`), and `null` declared or assigned
  into an `any` / `unknown` variable stays JS null
- **Classes with `*[Symbol.iterator]()`:** instances destructure
  (`const [a, b] = bag`, reading only as many values as are bound, so an
  endless iterator ends and its `finally` runs), spread into call and `new`
  arguments (`Math.max(...bag)`, `f(...bag)`), and `bag[Symbol.iterator]()`
  is a generator of its own; subclasses inherit all of it. Spreads that are
  not the only argument of a rest parameter (`f(1, ...xs, 2)`,
  `f(...xs, ...ys)`) now compile, for arrays too
- **Spread of a generator into arguments:** `f(...gen())` into a rest
  parameter failed to compile, and `xs.push(...unit.ops())` through a
  dynamic receiver asserted the generator's channel to an array
- **`(-Infinity).toFixed(n)`** returns `"-Infinity"` (it printed `-Inf`)

- **Namespaces of types only:** `namespace Tokens { export interface Def … }`
  is flattened like any namespace (`Tokens_Def`) instead of being dropped, so
  `Tokens.Def` resolves to its declaration (an unmatched regex group stored in
  one of its `string` fields stays `undefined` and `JSON.stringify` leaves it
  out: marked's `--tokens` printed `"title": ""` for a link definition without
  a title). Only type references `Ns.T` are rewritten for such a namespace, so
  a class merged with it keeps its value reads (`Scope.x`, `typeof Scope.x`)

- **Converting an object to a wider struct no longer reads or writes past
  it:** a conversion whose source struct's fields are a prefix of the
  target's (a member held in a merged union's slot) used to view the source's
  memory as the target, so the target's extra fields lay past the object — in
  the next object, or in size-class slack the garbage collector doesn't scan
  for pointers. Such a view is now made only where the object's memory is
  known to cover the target: a union narrowed to a member and widened back,
  or an object literal allocated union-sized (an object literal whose struct
  is a strict prefix of merged unions now gets room for their fields, with
  the pointer layout they share, so a member held in a union's slot stays the
  one object). Every other such conversion copies, through the identity
  cache. (A literal's struct read as the interface it matches plus the
  interface's key list `__keys` read the key list from whatever followed
  the literal: `JSON.stringify` crashed on marked's table cells)
- **Module initialization order:** a program's module-level code now runs in
  the import graph's evaluation order, as JS evaluates it — each module after
  the modules it imports, with an import cycle's back edge not waiting (the
  way Node starts evaluating a cycle mid-way through a module). It used to be
  the emission order, which a cycle (the React Compiler's entrypoint barrels,
  zod's) evaluates differently, leaving re-exported values uninitialized.
  Imports whose bindings the code never uses as values — which tsc's emit
  elides — no longer order inits either
- **`new F(…)` on a constructor-function value** now has JS `new` semantics:
  the function runs with `this` a fresh object, which it may return or fill
  (zod's `$constructor` factories read `this`); it used to be a plain call,
  so a function reading `this` saw nothing
- **`fn.bind(…)` on a function value held as any** returns a bound function
  (with the bound `this` and prepended arguments) instead of failing with
  "bind is not a function"
- **`Object.assign(fn, props)`** copies the properties onto the function
  value, where `fn.prop` reads them, instead of dropping them
- **`C.prototype[k] = fn` with a computed key** adds the method to the
  class's prototype (its instances call it with `this` the instance) instead
  of failing
- **A dynamic array method whose name a class or object literal declares
  too** (`values.map(…)` beside a `Result.map`) runs the array method on
  arrays and dispatches to the class on class instances, decided at run time
- **`x ??= v` on a nullable array variable** tests the reference itself
  instead of dereferencing it, which panicked when it was unset
- **An empty object literal (`{}`) is no longer a zero-size Go value** — Go
  gives every zero-size value the same address, which made every `{}` in a
  program one shared object (each zod schema's internals landed in one place,
  every schema reading the last-written definition)
- **Properties set on dynamic objects** are keyed by the object itself, so a
  garbage-collected object's address being reused cannot hand its properties
  to the new object
- **`Object.assign`/spread into a fresh object** skips a struct's internal
  `__`-prefixed fields
- **A property assigned a value its field's Go type can't hold** now replaces
  the property, as in JS: the field reads as undefined and the value is kept
  beside the object (`Object.defineProperty`-style visitors — Babel's traverse
  `explode` replaces a visitor function with `{ enter: fn }`) instead of
  leaving the stale value readable and dropping the assignment. Reads fall
  through a nil reference field to what was set beside the object, and
  `Object.defineProperty` with a getter/setter now defines a real accessor on
  class instances too (Babel's ParseError computes its `message` in a getter
  that self-assigns); it used to silently support them only on dynamic objects
- **A call's argument converted to a copy the callee changes** is written back
  at every statement position (plain calls, `x = f(op)`, `const x = f(op)`,
  `return f(op)`), including arguments written `node as SomeType` and calls
  through a mixin's virtual table, when the callee mutates the parameter's
  fields — directly or by passing it on to a function that does. The fields it
  changes are copied back to the original object, and ones the original's type
  has no slot for are kept beside it (Babel's parser passes its nodes between
  `parseExport`/`maybeParseExportDeclaration` and reads the fields back on the
  original); the copy's changes used to be lost, emptying the parse result
- **`arr.push(x)` on an array read out of a container** (`aliases[k].push(x)`,
  a Map's array value) stores the appended array back into the container, as
  push mutates it in JS; it used to append to a copy and drop it, which left
  @babel/types' alias tables empty and its node validators rejecting every node
- **A class instance passed where an interface type is expected** converts
  with the properties it carries beyond its class filling the interface's
  fields (Babel's parser keeps `imported`/`local` of an import specifier on a
  bare Node); the conversion used to build a zero-filled struct
- **`f?.call(thisArg, …)` on a function value** calls nothing when f is unset
  (an optional callback parameter's Go func type is nil); it used to deref nil.
  A `do { … = this.parseSubscript(…, state) } while (!state.stop)` also no
  longer loops forever: the state object the callee writes through the
  converted parameter is written back
- **An intersection type alias** (`ParseResult<File> = File & { … }`) compiles
  to a struct with every member's fields, and an interface renamed for a
  cross-module name collision still resolves its fields (and shadows a Node
  global's type) through the original name — the parser's `File` used to
  convert to a 3-field struct and Node's `File` global type leaked into Babel's
- **A nullable array parameter with a default** (`tokens: Token[] | null =
  null`) reads as nil when absent instead of dereferencing nil
- Optional chain calls guard the receiver, and a function's result type drives
  `return f(…)` conversions again after the write-back change
- **A destructured binding of an object's array field** binds the array
  itself, as in JS: push/pop/splice through it mutate the field's array
  (`const { context } = this.state` then `context.push(…)` in Babel's JSX
  tokenizer); it used to bind a copy and drop every mutation, flattening the
  tokenizer's element context stack
- **An array stored into a dynamic object is kept as a reference**, as JS
  arrays are shared: a push through any binding of the value reaches the
  object's entry (`(ids[name] = ids[name] || []).push(…)` building Babel
  traverse's Scope binding tables); the push used to append to a copy and
  never register a binding, which rejected every node in Scope's validators.
  `push`/`pop`/`shift`/`unshift` work on such references held as any
- **`x.push(…)` on an expando-stored array** (a bare parser Node's `body`)
  appends to the array the object holds; it used to append to a copy and drop
  it, which emptied every statement list the compiler's lowering walked
- **A mixin virtual method call returns its implementations' result** even
  when an abstract declaration types it `: void` (Babel:
  `return this.parseObjPropValue(prop, …)` over an
  `abstract parseObjPropValue(…): void`); the returned node used to be
  dropped, which made the compiler lower every function body to nothing
- **conformance:parallel:** example builds get the 10-minute budget the
  sequential runner already gave them (the vendored-package examples
  transpile tens of thousands of lines and go build the result — the React
  Compiler example used to be killed at 90 s and reported as a bare `exit 1`),
  and the largest example runs alone before the pack
- `.`, `^` and `$` follow JS's line terminators in every regex, `[]` and `[^]`
  mean what they do in JS, captures reset on each loop iteration, and `\p` is a
  property only with the `u` flag
- `\k<name>` in a regex literal panicked in RE2
- Slices of a long non-ASCII string rebuilt its whole index each time, making a
  lexer over non-ASCII input quadratic

## [0.5.0] - 2026-11-01

The `yaml` package's own CLI, compiled from its unmodified TypeScript source, as the first
flagship example: 100% output parity with Node on the yaml-test-suite in all four modes. Getting
there took transpiler fixes across the board, each with a conformance probe.

The second flagship example is the `marked` package's own CLI, compiled from marked's unmodified
TypeScript source: 100% output parity with Node on marked's spec suites (CommonMark, GFM and its
own tests, ReDoS inputs included) in three modes. Its fixes are listed under **marked** below.

### Added

- **Native app windows:** programs can open webview windows through the
  `@webviewjs/webview` API, so the same source runs under Node.js (the npm package) and compiled
  (built in). Windows embeds the system WebView2 through the vendored, pure-Go
  `jchv/go-webview2`; macOS and Linux, and Windows without the WebView2 runtime, open Chrome, Edge
  or Chromium in app mode. No cgo, and cross-compiling still works. The macOS and Linux path builds
  in CI but has not been run on those systems
- **`--gui`:** builds a windowed app with no console window on Windows (ignored for other targets)
- **examples/marked-cli:** marked v18.1.2 vendored unpatched (`vendor/marked/VENDOR.md`),
  `main.ts` porting upstream's `bin/main.js`, `parity.mjs` (2,859 cases: marked's commonmark,
  gfm, new, original and redos specs in default, `--no-gfm` and `--tokens` modes, compared byte
  for byte with Node) and `bench.mjs` (per-call latency on marked's README, throughput on ~10 MB
  of generated markdown)
- **marked:** function declarations inside functions and blocks (hoisted; async and generator
  ones too); `f.apply` / `f.call` on functions held as `any`; `Ns.T` of a namespace another
  module declares; generic interfaces used without type arguments, interfaces extending
  `Omit<>` / `Pick<>` / `Partial<>`, open object types and array types with properties
  (`T[] & { links: L }`); `process.stdout.write(data, callback)`; `split(sep, limit)` with a
  RegExp

- **examples/yaml-cli:** yaml v3.0.0-2 vendored unpatched (`vendor/yaml/VENDOR.md`), `main.ts`
  porting upstream's `bin.js`, `parity.mjs` (1,608 cases from yaml-test-suite data-2022-01-17
  in default, `--json`, `valid` and `lex` modes, compared byte for byte with Node) and
  `bench.mjs` (per-call latency on a docker-compose.yml, throughput on ~10 MB of generated
  Kubernetes manifests)
- `new Map(iterable)` from Maps, iterators, generators and `Object.entries`; plain objects and
  arrays as Map keys and Set members, by identity (they panicked as unhashable); generic type aliases
  (`type WithId<T> = T & { id: number }`); instantiation expressions (`g<number>`) and explicit
  type arguments in call results; `typeof f` as a function type
- `emitWarning(warning, type)`; `JSON.stringify(buffer)` as `{ type: 'Buffer', data }`

### Changed

- **examples/desktop-notes:** the UI now opens in a real webview window under both Node.js and
  TypeNative, instead of launching Edge or Chrome with `--app`. Closing the window ends the app
  directly, so the `/api/bye` beacon and the heartbeat timeout are gone. Running it under Node.js
  now needs `npm install` in the example folder

### Fixed

- **marked — arrays:** arrays are shared as in JS: an object type's array field, an `any[]`
  variable and a parameter holding one array see each other's pushes, also through `any`
  (`tok.tokens.unshift(…)`); a method returning its array argument returns that array
- **marked — regexes:** JS escapes (`\xHH`, `\u{…}`, `\cJ`, `\p{…}`, `\k<name>`) and JS's
  Unicode `\s` in every pattern, also in the backtracking engine; RegExp values stored in
  objects, built at run time and called through `any`; regexes that look behind the match
  (`^`, `\b`) at a non-zero offset; unmatched groups stay `undefined` through consts,
  conditionals and `string` fields (left out of JSON)
- **marked — strings and objects:** `toUpperCase` / `toLowerCase` map case as JS does (`ß` →
  `SS`, `İ` → `i̇`, final `ς`); `trim` uses JS's whitespace; `replace` with a `string | RegExp`
  pattern or a function value; JSON key order of object literals that list keys in another
  order than their type; `string | null` fields keep `null` and `undefined` apart (an optional
  one is an any field; a required one is written as `null` by `JSON.stringify`)
- **marked — type inference:** `let x;` assigned on every path holds its value type; long call
  chains on a fluent builder (`edit(re).replace(…).replace(…)…`) no longer take exponential time
  (inference is memoized per query); module-level names a local shadows; a `for…of` whose body
  never reads its variable compiles
- **marked — performance:** the regex backtracker works on byte offsets (no rune conversion of
  the input per match), repeats a single character class without allocating and tests ASCII
  against a table; regexes skip ahead with a first-byte prefilter (an anchored one fails at
  once) instead of running RE2 over the rest of a long input; strings built with `+=` in a loop
  are `strings.Builder`s. Rendering is now linear in the input
- **marked — self-hosting:** the native compiler builds and `npm run bootstrap:check` holds
  with this round's changes: a function literal stored where a function type is expected takes
  that type's (plain slice) array parameters, and a function value with array-reference
  parameters is adapted where plain slices are expected; a string-method name that some object
  literal's function also has (`x.startsWith(…)` on an any value) runs the string method on a
  string; functions in a `Record<K, F>` dictionary no longer count as such methods; a `+=`
  string accumulator used in a closure stays a plain string
- **Regexes:** unmatched groups are `undefined`; `new RegExp(src, 'g' | 'y')` keeps its flags;
  `$&`, `` $` ``, `$'`, `$<name>` and `$$` replacements; replacer callbacks get the match offset
  and the input
- **Objects:** `Object.assign({}, typed, overrides)` keeps the type and its function fields, and
  an explicit `undefined` override clears; integer-like keys of plain objects come first;
  `x.constructor` on any values; `null` in JSON and `any` data stays `null` (not `undefined`)
- **Classes:** a class picked at run time or passed as `new (…) => T` constructs; `this.name` in
  an Error subclass; optional array parameters passed on to defaulted ones (`super(items)`);
  `x as unknown as T[]` returns the value as is
- **Numbers:** `toFixed` rounds ties away from zero, also on `any` values and in callbacks
- **Control flow:** `for (; …; a, b)` with no initializer; function properties assigned twice;
  unread `for (const [k, v] of map)` bindings; `instanceof Date` narrowing
- **Type inference:** user-defined type guards (`(t): t is string`) narrow their argument; a
  conditional's branches are typed with the condition's narrowing; array callbacks' locals are
  typed from their own declarations; `o?.m()` and `o?.push(x)` on any values don't call through
  a nullish `o`; `flatMap` callbacks returning any values; a function declared to return
  `T[] | undefined` keeps `undefined` (it was an empty array); `xs[i] ?? d` over
  `(T | undefined)[]` elements; object literals assigned into any
  slots stay extensible
- **Self-hosting:** the native compiler builds again (`npm run build:native`; it also failed on
  0.4.2's coverage code) and `npm run bootstrap:check` holds: it turns its own source into the
  same Go as the Node CLI. The compiler's code no longer reads missing `Map` / `Record` keys
  as `undefined` (natively they read as `''`)
- **Performance:** string positions on long inputs no longer rebuild their code-point index per
  regex match (quadratic lexing); struct field lookups and struct-to-struct copies are cached

## [0.4.2] - 2026-10-28

`node:test` reporters, `run()`, coverage, snapshots and member mocks; four runnable examples
with Node-vs-TypeNative benchmarks, examples type-checked and built by the conformance suite,
and compiler fixes for names that shadow Go types, rest destructuring, number formatting, and
`Number()` on optional values.

### Added

- **`node:test`:**
  - `run({ files })`: files with literal paths compile in as entry points and run as child
    processes; their events stream back on a TestsStream — top-level numbering continues across
    files, child output becomes `test:stdout` / `test:stderr`, per-file summaries and coverage
    merge, and listeners get typed data (`run(…).on('test:fail', (data) => …)`)
  - coverage with `--experimental-test-coverage`: programs that import `node:test` count what
    runs over V8-style source ranges (functions, blocks, ternary arms, `&&` / `||` / `??`
    operands, class field initializers), with `node:coverage ignore` comments, `--test-coverage-include` /
    `-exclude` and the `-lines` / `-branches` / `-functions` thresholds; the lcov records and
    the tap / spec coverage table match Node's output
  - snapshots: `t.assert.snapshot` / `t.assert.fileSnapshot` with `--test-update-snapshots`
    (Node's `<test file>.snapshot` format), `snapshot.setDefaultSnapshotSerializers` /
    `setResolveSnapshotPath`; a missing file or entry names the update flag
  - `mock.method` / `mock.getter` / `mock.setter` on object literals, class instances
    (inherited members included, other instances unaffected) and namespace functions
    (`console.log`, `Math.random`, …); `.mock` reads the call record, `t.mock` restores after
    each test
  - failing tests report their `location` (`file:line:col`) in TAP, spec and junit
  - `--test-reporter-destination` pairs with `--test-reporter` (a file, `stdout` or `stderr`)
- **`node:test/reporters`:** `tap` / `dot` / `junit` as generator functions over an event
  source (an array, an async generator, a stream such as `run()`'s) and `spec` / `lcov` as
  Transform streams for `compose()` — Node's output, byte for byte
- **Streams:** `compose()` (pipe into a stream, or hand the source to a function — an async
  generator over the chunks, a reporter), and `.on()` / `.once()` return the stream, for
  chaining as in Node
- **Types:** `AsyncIterable<T>` / `AsyncIterableIterator<T>` / `AsyncGenerator<T>` map to
  channels (like `Promise<T>`), so async-iterable parameters type-check
- **Examples:** `todo-cli`, `dupe-finder`, `mandelbrot-png` and `desktop-notes` (a notes app in an
  Edge/Chrome app window), each with a Node-vs-TypeNative benchmark
- **Conformance:** every `examples/*/main.ts` is type-checked and built by the suite as
  `example-<name>`

### Changed

- `conformance.md` lists npm packages published only as JavaScript/CommonJS as 🚫 (their
  implementations have no types to compile from), not ❌

### Fixed

- **Object-literal methods:** reading one as a value (`const f = obj.method`) no longer calls
  it; getters still run on read, including when destructured (`const { double } = calc`)
- **`node:stream`:** programs that use streams but not `util.inspect` compile again (a
  `compose()` error message referenced `util.inspect`'s helper)
- **Names:** variables and parameters named like Go types (`string`, `bool`, `int32`, ...) no
  longer shadow the type; methods named like Go builtins (`copy()`, `len()`, `static make`) are
  callable (the declaration was renamed, the call wasn't), and inherited methods named like Go
  keywords (`range()`) compile
- **Destructuring:** `const [a, ...rest] = arr` gives `rest` the remaining elements (it compiled to
  a single element)
- **Numbers:** `String(n)`, templates and `JSON.stringify` print non-integers in plain notation
  from `1e-6` up to `1e21` (`1761603012345.678`, not `1.761603012345678e+12`), and exponents
  without padding (`1e-7`, not `1e-07`)
- **`Number()`:** converts optional strings and booleans (`Number(s)` with `s: string | undefined`
  gave `NaN`)
- **Conformance:** the detached child-process probe no longer spawns Unix `sleep` on Windows

## [0.4.1] - 2026-10-24

Node-accurate JSON (`stringify` with spacing and replacers, `parse` with a reviver, and JSON
modules), regexes with JS semantics that no longer re-scan the whole string on global matches,
`Date` and error-stack parity, generator iterator helpers, `go:embed` and
`go:runtime/coverage`, seven more Go bridge packages, and `async` calls that start when the
statement runs.

### Added

- **`JSON.stringify`:**
  - `space` (number or string) with Node's layout
  - replacer functions and key lists
  - `toJSON()` methods
  - Dates as ISO strings, `Map` / `Set` as `{}`
  - `TypeError`s for circular structures and bigints
- **`JSON.parse`:** reviver, and a `SyntaxError` for invalid JSON (it returned `null`)
- **Arrays:** writing past the end grows the array
- **Classes:** polymorphic `this` return types (fluent builders), and `obj[key]` on class
  instances and typed objects
- **Generators:** iterator helpers (`map`, `filter`, `take`, `drop`, `flatMap`, `toArray`,
  `forEach`, `some`, `every`, `find`, `reduce`), `Iterator.from` and `next()`
- **Weak references:** `WeakRef` / `FinalizationRegistry`
- **`Date`:**
  - `new Date(string)` (ISO and the formats `toString` / `toUTCString` produce), and
    `new Date(y, m, d, …)` in local time
  - `Date.parse`, the setters (`setHours`, `setUTCDate`, …), `getTimezoneOffset`
  - `toUTCString`, `toLocale*String` (en-US)
  - Node's `toString` format for `String(date)` and templates
  - Invalid Dates (`getTime()` is `NaN`)
- **Errors:** `err.stack` lists the TS frames (`at fn (file.ts:line)`); `AggregateError`
- **Functions:** `fn.bind`, `fn.name`, `fn.length`; `apply` on non-variadic functions, and
  `call` / `apply` on function declarations
- **Statics:** `Promise.withResolvers`, `Promise.try`, `Object.is`, `Object.groupBy`,
  `Map.groupBy`, `Array.of`, `Symbol.for` / `keyFor` / `description`, `BigInt()`,
  `BigInt.asIntN` / `asUintN`
- **`Number`:** `toExponential`, `isSafeInteger`, `parseInt` / `parseFloat`, `MIN_VALUE`,
  `NEGATIVE_INFINITY`
- **`Math`:** `fround`, `imul`, `clz32`, `asinh` / `acosh` / `atanh`, `sumPrecise`
- **`String`:** `codePointAt`, `String.fromCodePoint`, `substr`, `trimLeft` / `trimRight`,
  `isWellFormed` / `toWellFormed`, `toLocaleUpperCase` / `toLocaleLowerCase`, `split` limit,
  `lastIndexOf` position
- **`process`:** `stdout.columns` / `rows` / `getWindowSize()` (and `stderr`),
  `stdin.setRawMode` / `isRaw` (undone at exit), `umask`, on Linux, macOS, FreeBSD and Windows
- **`node:readline`:** `emitKeypressEvents` and `'keypress'` events (Node's key decoder)
- **`node:child_process`:** `spawn` `detached`, `child.unref()` / `ref()`
- **`node:dgram`:** multicast (`addMembership` / `dropMembership`, `setMulticastInterface`), and
  `setBroadcast` / `setTTL` / `setMulticastTTL` / `setMulticastLoopback` take effect (they were
  accepted and ignored)
- **Errors:** `err.errno` and `util.getSystemErrorName` / `Message` / `Map` use Node's numbers for
  the target OS (libuv's table: `ENOENT` is `-4058` on Windows, `ECONNREFUSED` `-61` on macOS) and
  libuv's messages; `getSystemErrorMap` has all 85 entries in Node's order
- **`node:dns`:** `resolveAny` / `resolveCaa` / `resolveNaptr` / `resolvePtr` / `resolveSoa`,
  `resolve4` / `resolve6` with `{ ttl: true }`, and the `Resolver` `tries` option
- **`node:module`** (`builtinModules`, `isBuiltin`), **`node:v8`** (`getHeapStatistics`,
  `serialize` / `deserialize`) and **`node:sea`** (`isSea`)
- **`node:crypto`:** `Hash` / `Hmac` as streams; AES key wrap ciphers (`id-aes*-wrap`,
  `id-aes*-wrap-pad`)
- **`node:http`:** `res.addTrailers()`
- **JSON modules:** `import data from './x.json' with { type: 'json' }` and
  `createRequire(import.meta.url)('./x.json')`, read at compile time
- **Workers and `fork` for another file:** `new Worker('./worker.ts')` / `fork('./child.ts')` compile
  that file into the binary as a second entry point, run in the child process
- **`node:test`:** `--test-name-pattern`, `--test-skip-pattern`, `--test-only` and
  `--test-reporter` (`tap`, `spec`, `dot`, `junit`) from `NODE_OPTIONS`; Node's notice for `.only`
  without `--test-only`
- **`node:stream`:** `'readable'` events and Node's `read()` / `read(size)`
- **`node:sqlite`:** statements are finalized once garbage-collected (they lived until
  `db.close()`); `db.serialize()` / `db.deserialize()`
- **Go bridges:** a probe for every bridged `go:` package, new ones for `debug/*`, `log/syslog`,
  `math/cmplx`, `net/http/fcgi`, `net/rpc`, `net/rpc/jsonrpc`, `net/smtp`, `testing/cryptotest`,
  `testing/slogtest` and `testing/synctest`. Along with them:
  - `pkg.T` in type annotations is the Go type (`let d: dwarf.Data | null = null`,
    `(t: testing.T) => …`)
  - `ref.value` can be written (`r.value = x`), also through `GoRef<T>` parameters, so TS classes
    can be `net/rpc` services
  - `chan<T>()` makes a `chan T`
  - TS records pass where Go takes a `map[K]V`
  - callbacks whose Go signature returns `(T, error)`
- **`go:embed`:** `embed.string(path)`, `embed.bytes(path)` and `embed.files(...patterns)` (an
  `embed.FS`) compile to `//go:embed` vars; the CLI copies the files next to the Go sources
- **`go:runtime/coverage`**, with a `--cover` CLI option that builds with coverage counters. Probes
  can pass CLI options with a first line like `// conformance-flags: --cover`

### Fixed

- **Regex performance:** global `replace` / `split` / `matchAll` and backreference or
  lookaround patterns no longer re-scan the whole string for every match (quadratic on long
  input); the self-hosted compiler builds itself ~10× faster
- **Regex empty matches:** `/g` patterns can match empty at the end of input
  (`'abc'.replace(/x*/g, '-')` is `-a-b-c-`)
- **Regex `split`:** follows JS: capture groups are included (`'a1b'.split(/(\d)/)` is `a`,
  `1`, `b`), `limit` is honored, and empty matches split like JS
  (`'aXbXXc'.split(/(?<=X)/)` is `aX`, `bX`, `X`, `c`)
- **Match `.index`:** `exec`, `match` and `matchAll` results have `.index` (a compile error
  before); `search` returns a character index (it returned a byte offset)
- **`match` with `/g`:** returns every match (it returned the first match's groups)
- **Arrays as strings:** `arr.toString()`, `String(arr)` and `` `${arr}` `` join elements with
  commas (they printed Go's `[a b]`)
- **`node:dns`:** `resolve(name, 'PTR')` queries the name's PTR records (it did a reverse lookup)
- **Templates:** `${err}` on an `Error` builds and prints `Name: message` (`null` when null)
- **`Date` annotations:** `let d: Date`, `Date` parameters, return types, fields and `as Date`
  compiled to an undefined Go type
- **Named imports of Node values:** `import { METHODS } from 'node:http'` keeps its array type
  (`METHODS.includes(…)` compiled as a string method)
- **`console.log` / `inspect`:** Maps and Sets nested in objects print as `Map(n) {…}` /
  `Set(n) {…}` (string-keyed Maps printed as plain objects)
- **Worker messages / `v8.deserialize`:** Sets arrive as Sets and both pass `instanceof`
- **`Array<T>` / `ReadonlyArray<T>` annotations** compiled to an undefined Go type
- **`stream.push(cond ? text : null)`:** a nullable string is a chunk or the end of the stream
  (`null` through it never ended the stream)
- **`hmac.digest()` a second time** returns an empty result, as in Node (it threw)
- **Destructured callback parameters** (`([k, v]) => …`, `({ a }) => …`) in `map` / `filter` & co.
  were unsupported syntax
- **`[...map]`, `map.entries()`** and **`{ ...record, k: v }`** (such as `{ ...process.env }`)
  did not build
- **`+` on two dynamic values** concatenates when one is a string (`'a' + 1` gave `1`)
- **`Object.keys` / `values` / `entries` and `for...in`** on typed objects (interfaces, object
  literals, class instances) did not build
- **`JSON.parse`:** objects keep the text's key order (they came out sorted)
- **Indexing a typed array held as `any`** (`record.list[1].id`) gave `undefined`
- **Worker / IPC messages and `v8.deserialize`:** objects keep their key order (they arrived
  sorted), records arrive as plain objects rather than `Map`s, and both convert to typed
  `Record` fields
- **Optional method calls as statements** (`port?.postMessage(x)`) on `void` methods, and
  `process.send?.(…)` / `process.disconnect?.()`, did not build
- **Dates:** local getters on `new Date(ms)` used UTC
- **Async arrows:** async arrows kept as values return promises (`return` of a plain value didn't
  build)
- **`.then` on async calls:** the call starts when the statement runs, like JS (it started inside
  the background goroutine, where `exec()` registering its listeners off the event loop could
  race it)
- **Maps:** `[...map.keys()]` / `[...map.values()]` build
- **Optional chains:** comparing an optional chain or an `any` value with `null` / `undefined`
  sees a nil pointer inside it
- **`length` fields:** `obj.length` on an object with its own `length` field read it (it compiled
  to Go's `len()`)
- **Error casts:** `(err as Error)` works on instances of custom error classes
- **`any` variables:**
  - a variable declared `any` / `unknown` with a primitive initializer is dynamic:
    `const s: any = '6'; s - 1` builds, and reassigning another type works
  - `==` between `any` values coerces like JS
  - `<T>x` converts like `x as T`
- **Class members:**
  - `#x` and `x` in one class no longer collide
  - private fields and static properties stay out of `JSON.stringify`

Programs that built Go that didn't compile, or computed a wrong value, with no TypeNative error:

- **Classes:**
  - methods without a return-type annotation compiled as returning nothing; they now infer it
    like functions do, including returns nested in `if` / loops / `switch` / `try`
  - field initializers ran before `super()` and the parameter properties, so
    `d = this.k * 2` read `0`
  - static members and getters / setters are inherited (`Child.make()`, `super.v`)
  - private accessors (`get #x()`), `static #x` and `#x in obj` work
  - async methods are lowered like async functions
  - `instanceof Map` / `Set` / `Date` / `Array` work, and `instanceof Parent` is true for
    subclass instances
- **Control flow:**
  - a `switch` that covers every case without `default` builds; so does any statement after a
    `switch`
  - labeled blocks support `break label`
- **Async:** `return otherPromise()` in an async function settles with the awaited value, and
  unannotated async functions build
- **Values and operators:**
  - numeric enum reverse mapping (`Color[0]`)
  - string enum members concatenate and print as strings (`console.log` printed `'a'`)
  - bigint bitwise and shift operators
  - Date arithmetic and ordering (`b - a`, `+d`, `a < b`)
  - `any` operands of `-` / `*` / `/` convert like JS (`'6' - 1` is `5`)
- **Objects:**
  - object-literal setters (they were dropped)
  - repeated interfaces / enums, and an interface named like a class, merge
  - `Object.hasOwn` / `defineProperty` with a computed key build instead of crashing the
    compiler
  - unsupported decorators and descriptors are reported as diagnostics instead of crashes
- **Go bridges:** a blocking call (`time.Sleep`) inside a callback failed to build, a panic in
  one was swallowed, and `time.Sleep` hung inside a `synctest` bubble
- **`for (;;)`** without an initializer or update crashed the compiler

### Documentation

- `conformance.md` separates ❌ (not implemented yet, feasible) from 🚫 (will not be implemented)
  and explains why for each row. Several rows that were ❌ for "impossible" reasons are now
  marked feasible: terminal size and raw mode, `umask`, `getCallSites`, workers and `fork` for
  another file, and freeing SQLite statements on GC
- Rows for gaps the matrix didn't list, each checked by compiling a small program. Among them:
  - Date parsing, setters and arithmetic
  - `JSON.stringify` `space` / replacer / `toJSON`
  - `err.stack`, `bind`, `Intl`, `Temporal`, `WeakRef`
  - class methods without a return-type annotation
  - field initializers that run too early
  - `instanceof Map` / `Date`
  - static and accessor inheritance
- A "Roadmap: known limitations" section, which the link in CONTRIBUTION.md pointed to
- The Go bridges table has no ⚠️ ("typed, no probe yet") status any more. A probe that can't run on
  a platform opts out with a first line like `// conformance-skip: win32 (reason)`
- `go:plugin`, `go:unsafe`, `go:runtime/race` and `go:runtime/cgo` are 🚫 (cgo or raw memory),
  each with the reason

## [0.4.0] - 2026-10-19

A fuller CLI (`--target` cross-compilation, `--release`, `--emit-go`), typed arrays, Brotli and
`fs.watch`, and TS classes that satisfy Go interfaces such as `heap.Interface`. Three sample apps
now run as tests.

### Added

- **CLI**: `--help`, `--version`, `--target <os/arch>` (cross-compiles through `GOOS` /
  `GOARCH`; `--script` refuses foreign targets), `--release` (`-trimpath -ldflags="-s -w"`),
  `--emit-go <dir>` (writes the Go sources and `go.mod` and stops), the entry file as a bare
  argument, and `--flag=value`. Unknown options exit with code `2`, and a missing or older Go
  toolchain (below 1.26) is reported before anything is built
- **Typed arrays**: `Int8Array`, `Uint8ClampedArray`, `Int16Array`, `Uint16Array`,
  `Int32Array`, `Uint32Array`, `Float32Array`, `Float64Array` (indexing, `from` / `of`,
  `fill` / `set` / `subarray` / `slice`, the callback methods, `sort`, `join`, iteration),
  `ArrayBuffer` (`slice`, `isView`) and `DataView`. Views made on an `ArrayBuffer` share its
  memory, and writes convert like JS; `new Uint8Array(arrayBuffer)` is a view too
- **Go interfaces**: a TS class passed where Go expects an interface (`heap.Interface`,
  `sort.Interface`) gets an adapter with the exact Go method signatures, so `go:container/heap`
  works and `sort.Sort` takes classes
- **Brotli** in `node:zlib`: `brotliCompressSync` / `brotliDecompressSync`, the callback and
  promisified forms, `createBrotliCompress` / `createBrotliDecompress` and `constants.BROTLI_*`,
  on the vendored `github.com/andybalholm/brotli` (byte-identical to Node's output)
- **`fs.watch`** (`recursive`, `persistent`, `signal`, `ref` / `unref`), `fs.watchFile` /
  `unwatchFile` and `fs/promises` `watch`, on the vendored `github.com/fsnotify/fsnotify`
- `x instanceof Int32Array` / `URL` / any Node global class
- Three sample apps run as tests (`conformance/app-*.ts`): a `wc`-style CLI, a JSON API on
  `node:http` + `node:sqlite`, and a stream pipeline with gzip / Brotli

### Changed

- Every build goes through `dist/go.mod` (`go build -C dist`), and generated Go files start
  with Go's `// Code generated … DO NOT EDIT.` header
- Vendored Go modules are linked only into programs that import them (`npm run vendor:go`
  now vendors sqlite, Brotli and fsnotify)

### Fixed

- A subclass without a constructor takes its parent's constructor arguments (it compiled to a
  constructor with no parameters)
- `new C([1, 2])` passes array literals to constructors whose array parameter is a shared
  reference
- `this.field` has the field's type inside class bodies, so `Map` / `Set` fields dispatch their
  methods (`this.counts.set(k, v)` called a Go method `set` that doesn't exist)
- Tuple elements read with their declared types (`pair[0]` of a `[string, number]` is a
  string), including in the callbacks of `sort` / `map` / … on tuple arrays
- `rows.map((r) => ({ … }))` and `reduce` accumulators take the contextual type (a function
  returning `Note[]` builds `Note`s, not anonymous structs)
- Object literals with computed keys (`{ [constants.BROTLI_PARAM_QUALITY]: 4 }`) are objects keyed
  by the computed value (they compiled to a struct field named `undefined`)
- `(x as T)` on a Go `any` result (`heap.Pop(h) as Task`) asserts the type, and so does
  `this.items.push(x as T)`
- Timers fire in deadline order (then creation order) when several expire together, as in
  Node; timer goroutines that woke at once on a busy loop or coarse OS clock could run out of
  order

## [0.3.1] - 2026-10-18

### Fixed

- `node:tls` on macOS: an untrusted certificate chain reports Node's codes
  (`DEPTH_ZERO_SELF_SIGNED_CERT`, `SELF_SIGNED_CERT_IN_CHAIN`,
  `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`) like on other platforms; the platform verifier returns
  a plain error, not `UnknownAuthorityError`
- `go build` runs with `-trimpath`, so vendored packages (the ~5 MB sqlite driver) are cached
  once instead of recompiled for every project directory, and builds are reproducible
- `conformance-parallel.mjs` builds one sqlite probe first so a cold cache doesn't time out
  every sqlite probe at once on small runners; the `node:sqlite` `location()` probe compares
  canonical paths (symlinks, Windows 8.3 short names)

## [0.3.0] - 2026-10-18

Errors now point at your TypeScript. Programs are type-checked before they're transpiled, code
TypeNative can't compile stops the build with its position, and Go build errors and panics
report `.ts` lines. CI runs the suite on Linux, Windows and macOS, and all 398 probes pass on
Windows (four failed there before), through both the Node CLI and the self-hosted compiler.

### Added

- **Type-checking**: the CLI type-checks the entry file and its imports before transpiling,
  using the nearest `tsconfig.json` (or `lib: []` plus the bundled `typenative` declarations),
  and stops on errors (`main.ts:4:7: error TS2322: …`); `--no-typecheck` skips it. The
  self-hosted compiler runs the same check on typescript-go (`tsparser --check`)
- **Line directives**: generated Go carries `/*line file.ts:line:col*/` directives, so
  `go build` errors and panic stack traces report TypeScript files and lines; runtime helpers
  keep their own `dist/code.go` positions. Both parsers emit `line` / `column` on AST nodes
- `TranspileResult.diagnostics`, and `fileName` / `goFile` / `goos` transpile options
- `npm run bootstrap:check`: the self-hosted compiler must emit byte-identical Go for
  `src/main.ts` to the Node CLI's; `conformance-parallel.mjs --native`
- CI on Ubuntu, Windows and macOS, `check:go-types` in CI, and a self-hosted compiler job
  (bootstrap fixpoint + the suite through it)

### Changed

- Unsupported syntax and unsupported `node:` modules are errors with a position
  (`main.ts:2:1: error: Unsupported syntax: WithStatement`) instead of warnings followed by
  broken Go; `;` and `debugger` statements compile to nothing
- Generated Go is deterministic: temp and renamed identifiers come from a generator seeded per
  transpilation instead of `Math.random`, so the same source always gives the same Go
- Code typed into `--script`'s prompt is saved as `dist/script.ts` (type-checked, and named in
  errors)
- Scaffolded `tsconfig.json` sets `skipLibCheck`
- `node:sqlite` `function()` / `aggregate()` callbacks are typed `(...args: any[])`: arguments
  convert to the types the callback declares
- The release workflow builds `bin/` before testing and publishing; `conformance-parallel.mjs`
  sizes its worker pool to the machine
- Probes that depend on the OS (`lib-node-dns-resolver`, `lib-node-util-parse-args`) hold on
  Windows, and the conformance probes type-check (`conformance/tsconfig.json` sets
  `skipLibCheck`)

### Fixed

- Windows: `os.totalmem()` / `os.freemem()` / `os.uptime()` read the OS (they returned the
  process's own memory, `0` and `0`); `performance.now()` keeps increasing between calls, so
  marks taken in a row keep their order (Go's Windows clock repeats readings)

## [0.2.0] - 2026-10-18

The Go standard-library bridge (`go:*` imports) goes from 73 to 154 probed packages, with 16
left typed-only and 6 excluded. Most of the new coverage came with bridge fixes found by the
probes: callbacks, generics, tuples, struct fields and constants now behave the way the
generated types say they do.

### Added

- **Go probes**: compress (flate, zlib, lzw, bzip2), archive/tar, encoding (json, base32,
  ascii85, asn1), mime/quotedprintable, unicode/utf16, hash (adler32, crc64, maphash), crypto
  (sha3, hkdf, pbkdf2, des, rc4, fips140, ecdh, ecdsa, elliptic, mlkem, mlkemtest, x509, pkix,
  tls metadata, dsa, hpke), fmt, path, io/fs, io/ioutil, maps, iter, unique, weak, structs,
  image (color, palette, draw, gif, jpeg), go/* (parser, ast, scanner, printer, constant,
  build, build/constraint, doc, doc/comment, types, importer), html/template,
  text/template/parse, regexp/syntax, reflect, net (loopback TCP, textproto, cookiejar,
  httputil, httptrace, pprof, cgi), runtime (metrics, pprof, trace), time/tzdata, os/user,
  debug/buildinfo, math/big, testing (testing, fstest, iotest, quick), database/sql (+driver),
  syscall
- **Go generics**: type args are inferred recursively from the arguments and through constraint
  core types (`Map ~map[K]V`); callback params of generic functions and methods on generic
  receivers (`unique.Handle[T].Value`) are concrete
- **Go callbacks**: TS closures passed to Go (params or struct fields) get the exact Go
  signature — int params read as numbers, block bodies work, returns convert to the result type
- `for (const [k, v] of seq2)` over `iter.Seq2`; destructuring multi-value Go calls types each
  element; printf-style calls pass numbers to `%d %x %o %b %c %U` as `int64`
- `String.indexOf(search, fromIndex)`
- `npm run check:go-types` type-checks the `go:*` probes against `types/typenative-go.d.ts`
- **Node networking**: `node:net` (TCP / Unix servers and sockets as duplex streams, Node's
  `ECONNREFUSED`-style errors, `isIP`), `node:dns` (+ `dns/promises`), `node:http` /
  `node:https` (servers on `net/http`, `request` / `get`, `STATUS_CODES`, `METHODS`),
  `node:tls` (Node's certificate checks and error codes, `getPeerCertificate`), `node:dgram`,
  and the global `fetch` with `Headers` / `Request` / `Response`
- **`node:async_hooks`**: `AsyncLocalStorage` and `AsyncResource`; the event loop carries an
  async context through timers, `nextTick`, microtasks, promise callbacks, awaits, fs / dns
  callbacks, streams and servers
- **`node:test`**: `test` / `describe` / `it` with hooks, subtests, skip / todo, timeouts and
  `mock.fn`; Node's TAP (or, on a terminal, spec) report and exit code
- **`node:worker_threads`**: workers re-run the program as child processes linked over
  loopback TCP (structured-clone messages, `workerData`, `terminate`, errors), plus
  `MessageChannel` / `MessagePort` / `BroadcastChannel`; globals `__filename` / `__dirname`
- `new Promise((resolve) => setTimeout(resolve, ms))`: `resolve` / `reject` can be passed as
  values
- **`node:stream/web`**: `ReadableStream` / `WritableStream` / `TransformStream` with readers,
  writers, controllers, queuing strategies, `tee` / `pipeTo` / `pipeThrough` and `for await`;
  `TextEncoderStream` / `TextDecoderStream`, `CompressionStream` / `DecompressionStream` (also
  globals); `Readable.toWeb` / `fromWeb` & co. and `stream.compose`
- `Blob` / `File` (`node:buffer` and globals) and `FormData`; fetch streams bodies
  (`response.body`, `ReadableStream` uploads), sends Blob / FormData bodies and reads
  `blob()` / `formData()`
- `TextDecoder#decode(bytes, { stream: true })`
- **`node:crypto`**: `scrypt` / `scryptSync`; callback forms of `pbkdf2`, `hkdf`,
  `randomBytes`, `randomFill`; `KeyObject` with `createPrivateKey` / `createPublicKey` /
  `createSecretKey` and PEM / DER / JWK import and export; `generateKeyPair(Sync)` (RSA, EC,
  Ed25519, X25519) and `generateKey(Sync)`; `sign` / `verify`, `createSign` / `createVerify`
  (PKCS#1 v1.5, PSS, ECDSA DER / P1363, Ed25519); `publicEncrypt` & co.; ECDH and classic
  Diffie-Hellman (MODP groups); `generatePrime` / `checkPrime`; `X509Certificate`; and
  `crypto.subtle` (digest, keys, sign / verify, AES-GCM / CBC / CTR, RSA-OAEP, PBKDF2 / HKDF /
  ECDH / X25519 derivation, wrap / unwrap)
- **`child_process.fork`** with an IPC channel (`send` / `'message'` / `disconnect`;
  `process.send` / `process.on('message')` in the child) and **`node:cluster`**: workers share
  listening ports through the primary, which relays connections round-robin; cluster and worker
  events, `disconnect`, `setupPrimary`
- **`node:http2`** on `net/http`'s HTTP/2: h2c and TLS servers with the `'stream'` API
  (`respond`, `respondWithFile`) and the compatibility `(req, res)` API; `connect()` client
  sessions whose `request()` streams emit `'response'` with `:status`
- `path.matchesGlob`; Buffer `read/writeBig(U)Int64LE/BE`, `swap16/32/64`, `buffer.isUtf8` /
  `isAscii` / `transcode`; `util.parseArgs`, `getSystemErrorName` / `Message` / `Map`,
  `MIMEType`, `parseEnv`, `aborted`, `debuglog`, `toUSVString`; `process.loadEnvFile`
- `process.on('uncaughtException' | 'uncaughtExceptionMonitor' | 'unhandledRejection' |
  'beforeExit')`, `process.cpuUsage` / `resourceUsage` / `availableMemory`; `os.totalmem` /
  `freemem` / `uptime` / `loadavg` / `release` / `version`; timer handles with `ref` / `unref` /
  `hasRef` / `refresh` / `close`; `PerformanceObserver`, `performance.timerify` /
  `eventLoopUtilization`, `createHistogram`, `monitorEventLoopDelay`; `events.errorMonitor`,
  `captureRejections`, static `getMaxListeners` / `setMaxListeners`, `addAbortListener`
- zlib callback forms (`gzip(buf, [options], cb)` & co.) and `util.promisify` of them;
  `readline.cursorTo` / `moveCursor` / `clearLine` / `clearScreenDown`;
  `diagnostics_channel.tracingChannel` (`traceSync` / `tracePromise` / `traceCallback`) and
  `channel.bindStore` / `runStores`; `net.BlockList` / `SocketAddress`; `dns.Resolver` (own
  servers, `timeout`, `cancel`), `setServers`, `lookupService`; `tls.checkServerIdentity` (and
  the `connect` option); HTTP `'upgrade'` / `'connect'` on servers and clients; node:test
  `t.assert` and `mock.timers`; `console.table`
- `new Error(message, { cause })` / `err.cause`; fetch refuses the Fetch standard's bad ports;
  `net.Stream` and the `autoSelectFamily` defaults
- **`node:sqlite`**: `DatabaseSync` / `StatementSync` (`run` / `get` / `all` / `iterate`, named
  and bare parameters, `readBigInts`, `returnArrays`, `columns()`, `expandedSQL`), `function()`,
  `aggregate()` (window functions), `setAuthorizer`, `limits`, `createTagStore()`, `backup()`,
  and Node 24's error codes and messages. SQLite comes from github.com/ncruces/go-sqlite3 (Wasm
  translated to Go: no cgo), vendored in `govendor/` by `npm run vendor:go` so builds need no
  network. `loadExtension`, sessions and `serialize` are not available
- conformance.md gives each unsupported Node module (`vm`, `repl`, `inspector`, …) its own section

### Fixed

- **Go types**: void functions were typed as returning `GoError`; params now accept what the
  bridge converts (`number[]` for `[]byte`, one-char strings for `byte`/`rune`, `null` for
  nil-able types, an array for variadics, an optional trailing `error`); pointers to basics are
  `GoRef<T>`; typed constants keep their named type; aliases resolve (`os.FileMode`); named
  slice/map types keep their methods (`net.IP`); `iter.Seq` is iterable; unimportable
  `*/internal` packages are dropped and `runtime/cgo` is excluded
- **Go bridge**: path-qualified types (`net/http.Cookie`) are localized and imported; unused
  type-only imports are dropped and `import 'go:pkg'` emits `import _`; field reads/writes
  convert numbers on any receiver; `null` comparisons on nil-able Go values are real nil checks;
  `===` with typed constants coerces; `ref<T>().value` dereferences; `json.Unmarshal` fills a
  `Record` ref
- `npm run gen:go` runs from the repo root again
- The self-hosted compiler (`npm run build:native`) builds again; the `src/go/*` modules are
  transpilable by TypeNative
- Object literals whose keys aren't identifiers (`{ 'Content-Type': … }`) compile (as records)
- `const { a, b } = f()` evaluates `f()` once
- `await` inside async arrow callbacks no longer blocks the event loop (every `await` goes
  through `TnAwait`)
- `JSON.parse` assigned to an interface type converts into its struct (it was `nil`); typed
  callback parameters accept decoded JSON-like values
- `for await` over a stream that errors throws the error (it ended the loop silently)
- `const { value, done } = obj` on Node class instances types the bindings (and reads
  accessors); `x as File` asserts dynamic values to Node classes
- `Response#clone()` of a network body no longer blocks the event loop (both copies stream it)
- The self-hosted compiler no longer crashes on `const [a, b] = call()`
- A detached top-level async call with arguments (`run(a, b);`) passes them (they were dropped)
- A function that only returns `undefined` compiles (its result type was `nil`)
- `gunzip` of data without a gzip header fails with `incorrect header check`, as in Node
- Error properties declared by both `NodeJS.ErrnoException` and `AssertionError` no longer hide
  each other (`(e.cause as Error).message` typed the cause as unknown)
- Negative bigint literals and `-x` on bigints; hex / octal / binary bigint literals;
  `p.then(() => …)` on a `Promise<void>`; `JSON.stringify` of records keeps their keys (it
  printed the map's internals); `String(x)` / template literals use a Node class's `toString()`
- Top-level variables named like an imported Go package (`rsa`, `pem`, `encoding`, `http`, …) are
  renamed instead of clashing with it; `bigint.toString(radix)`; `ArrayBuffer` annotations and
  `byteLength` on Buffers
- Object literals with `$` in a key (`{ $id: 1 }`) compile (as records); `rows as Row[]` on an
  array of dynamic values converts each element; records held in dynamic values read their keys
  (`row.name`, `row['name']`, `Object.keys(row)`, `row as Row`); `bytes[i]` on a dynamic
  `Uint8Array`; `x === 1n` when `x` is `number | bigint`
- `arr.reduce(…)` has a result type (functions returning it compiled without a return value); a
  typed arrow parameter is no longer mistaken for an earlier variable of the same name
- `(c) => (body += c)` arrow bodies; `console.log(x?.y)` prints optional strings / numbers
  without quotes; the self-hosted compiler no longer crashes on `console.log` arguments of
  unknown type

## [0.1.3] - 2026-10-15

Decorators and JSX arrive alongside a broad language-surface expansion (`using`, `new.target`,
`for await`, namespaces, dynamic `import()`), and `types/typenative.d.ts` grows into a complete
lib replacement. The conformance suite grows to 241 probes — including its first `.tsx` probe —
and passes fully through the dev CLI.

### Added

- **Language**: `using` declarations — `[Symbol.dispose]()` runs when the enclosing block or
  function exits, in reverse declaration order; `new.target` (constructors pass the target class
  name through `super()` chains); `for await...of`; the `arguments` object; namespaces; computed
  and heterogeneous enums; callable/construct signatures (`type F = { (): void }` — a class passed
  as a value is its constructor); ambient declarations (`declare const` / `declare function` /
  `declare module`); string, numeric and boolean literal types (single literals, unions,
  literal-union `Record` keys)
- **Decorators**: standard method and class decorators — decorator factories (`@tag('x')`),
  stacked decorators, static methods — applied where the class is defined; `this` in the wrapper
  is the decorated method's receiver; `f.call` / `f.apply`
- **JSX**: `.tsx` files render JSX to HTML strings — text is escaped, void tags self-close
  (`<br/>`), components are called with their props, `className` maps to `class`, boolean
  attribute shorthand (`disabled`) and fragments flatten; both parsers take a tsx flag and
  `.tsx` imports resolve
- **Modules**: re-exports (`export { x } from './y'`), side-effect imports (`import './x'`),
  dynamic `import()` (async), `import x = require('y')`; top-level statements of imported
  modules execute through a generated `init()`
- **Typing**: rest-parameter function types `(...args: T[]) => R` become variadic Go func types
- **Library**: `String.normalize` — backed by `golang.org/x/text/unicode/norm`, vendored from
  GOROOT's vendor tree via a `replace` in `dist/go.mod`, so builds need no network; object
  literals of method-bearing interfaces; `new Set([...spread])`
- **Type definitions**: `types/typenative.d.ts` expands by ~500 lines — `Generator`/`AsyncGenerator`
  and the `Iterable`/`AsyncIterable` families, `Disposable`, `Awaited`, `TemplateStringsArray`,
  `ArrayLike`, real mapped types for `Partial`/`Required`/`Readonly`/`Pick`/`Omit`/`Record`,
  `RegExpExecArray`, constructor interfaces (`Array`/`String`/`Number`) and the `JSX` namespace
- **Project config**: `types/tsconfig.json` — a standalone `lib: []` project for the
  lib-replacement d.ts, so editors don't load es5 libs alongside it (TS6200, duplicate identifiers)

### Changed

- The conformance runner picks up `.tsx` probes; scaffolds pin `typenative ^0.1.3`; `dist/`
  cleanup also removes stale `go.mod`/`go.sum`
- Both parsers emit `declarationKind` (`var`/`let`/`const`/`using`/`await using`) on variable
  declaration lists; tsparser takes `--tsx` and emits `JsxText`
- README rewritten: requirements, quick start, CLI reference, and expanded language/stdlib tables

## [0.1.2] - 2026-10-13

The type system and standard library catch up with the conformance matrix: generics gain
constraints, defaults and generic interfaces; utility types, `keyof`/`typeof`, intersections,
conditional types and mapped types lower to Go; Promise, timer, Object, collection and math
built-ins round out. The conformance suite grows to 219 probes (including 15 for rows that
already worked — `console.error`/`warn`, `Map`/`Set.clear`, `node:url`, `process.cwd`, `split`
with a RegExp, access modifiers, `const enum`, `import type`, indexed access types, literal
types, hex/octal/binary literals, `override`, template literal types, `var`) and passes fully
through the dev CLI; the stage-1/stage-2 bootstrap fixpoint holds.

### Added

- **Generics**: constraints (`T extends U`), defaults (`T = U`), generic interfaces, class
  expressions, index signatures, `keyof` and mapped types
- **Type operators**: `keyof T`, `typeof x`, `readonly T[]`, intersections `A & B` (merged into
  one struct), conditional types (`T extends U ? X : Y`) with `infer`, `void`/`never`/`object`,
  the `void` operator, `satisfies`
- **Utility types**: `Partial`, `Required`, `Readonly`, `Pick`, `Omit`, `NonNullable` (lowered to
  the base type)
- **Language**: async generators (`async function*` driven by `for await`), labeled tuple
  elements with optional and rest members (`[x: number, y?: string, ...rest: number[]]`),
  overload signatures, `this: T` parameters, `asserts x is T`, optional call `f?.()` (checks the
  function value; the result is nullable), comma-separated declarators/updates in `for` headers
  (`for (let i = 0, j = 10; …; i++, j--)` via Go's parallel forms), import renaming
  (`import { a as b }`), `static { … }` blocks → `func init()`, self-referencing arrow functions
  (`const f = (…) => … f(…) …`)
- **Promises & timers**: `Promise.prototype.reject`/`catch`/`finally`, combinators
  `race`/`allSettled`/`any`, `Promise.resolve`; `setTimeout` returns a handle that `clearTimeout`
  stops; `setInterval`; `queueMicrotask`
- **Objects**: `Object.hasOwn`, `Object.defineProperty`, `Object.fromEntries`, integrity methods
  (`freeze`/`seal`/`preventExtensions`)
- **Collections**: `WeakMap`/`WeakSet`; ES2024 `Set` operations (`union`, `intersection`,
  `difference`, `isSubsetOf`, …); array `concat` (flattens one level), `copyWithin`, `toSpliced`,
  `toSorted`, `toReversed`, `with`, `reduceRight`; `any` receivers accept the newer array methods
  through array-only method casts
- **Strings, numbers, regex**: `String.raw`, `toPrecision`, `String()`/`Boolean()` with JS
  formatting and truthiness; regex `y`/`u` flags and `.source`/`.flags`
- **Globals**: `globalThis`, `structuredClone`, `isFinite`, `encodeURIComponent`/
  `decodeURIComponent`; `Math` constants (`PI`, `E`, `SQRT2`, …) and `hypot`/`cbrt`/`expm1`/
  `log1p`/hyperbolics/inverse trig/`atan2`
- **Date**: `getUTC*` getters and `Date.UTC`
- **Semantics**: functions stored in `Record`s are called as values — `rec.fn(args)` lowers to
  `rec.Get("fn")(args)` (previously dispatched as a built-in method, so `handlers.sort(x)` ran an
  array sort); names that are also JS `Map` methods stay Map methods unless the receiver is typed
  as a `Record`; dynamic `obj[key] = v` writes; mixed array literals (`[['a', 1]]`) become
  `[]interface{}`

### Changed

- tsparser emits the raw text of template literals

### Fixed

- `JSON.stringify` no longer HTML-escapes `<`, `>`, `&` in the reflection path (`json.Marshal`
  produced `\u003c`); stage 1 and stage 2 of the bootstrap generate identical Go again
- `Date.toISOString` printed the month twice (`2006-01-01` instead of `2006-01-02`)
- `??` passed to a nullable parameter is boxed; object literals nested in dynamic objects stay
  dynamic; shorthand properties (`{ x }`) read narrowed variables correctly

## [0.1.1] - 2026-10-10

The conformance suite is fully green: all 147 probes pass (up from 95/147), through both the dev
CLI (`node bin/cli.js`) and the self-hosted native compiler (`npm run conformance -- --native`).

### Added

- **Language**: array/object destructuring with defaults and elision, computed keys, `for...in`,
  labeled loops (`continue outer` / `break outer`), `as const`, type guards (`p is T`),
  generators (`function*` / `yield` / `yield*`) and `*[Symbol.iterator]()` custom iterators,
  `async`/`await` with `new Promise`, `.then` and `Promise.all` (lowered to goroutines over
  channels, with pending callbacks and timers drained before exit), `setTimeout`
- **Modules**: `import.meta.url` — the `file://` URL of the running program
  (`os.Executable` through the `pathToFileURL` lowering)
- **Classes**: inheritance with `super` (methods copied onto subclasses for `this` dispatch),
  abstract classes, `#private` fields, static members typed from initializers, getters/setters
  (`c.v` reads/writes rewrite to `Get_v()`/`Set_v()`), interface `extends` (inherited properties
  flattened into the derived struct), object-literal methods and getters
- **Errors**: `throw new Error` / `new Error(message)` produce a real error value — custom error
  classes via `extends Error`, `instanceof` and `.message` on caught values
- **Typing**: generic functions via Go generics (call sites infer type arguments), numeric enums
  as plain numbers, tagged templates, JS loose equality (`0 == false`) with `bool`/number/string
  coercion, `p is T` predicates returning `bool`
- **Runtime values**: `bigint` (`2n ** 64n` etc. via `math/big`) and `symbol` (unique pointers,
  usable as record keys)
- **Library**: array `splice`, `fill`, `entries`, `flatMap`, `findLast`/`findLastIndex`,
  `lastIndexOf`, `new Array<T>(n)`, `Array.from`, `join()` defaulting to `","`, in-place
  `reverse`; `charCodeAt`/`String.fromCharCode`/`localeCompare`; `Date` (`new Date(ms)`,
  `getTime`, `toISOString`, `Date.now()`); `Object.assign`; `.length` counts UTF-8 code points
  and `[...str]` spreads runes
- **Regex**: `/g` regexes carry `lastIndex` state (`re.exec` loops terminate); named groups
  (`(?<name>` → `(?P<name>`, `exec` returns a match with `.groups`); backreferences and
  lookbehind/lookahead run on a small backtracking engine (RE2 does not support them)
- **Semantics**: arrays are references — `const b = a; b.push(3)` is visible through `a`
  (array variables hold `*[]T`)

### Changed

- `JSON.stringify` serializes through reflection, so unexported (auto-generated) struct fields
  are included
- `Object.assign` copies sources (structs, maps, dynamic objects) into an ordered map
- `throw` panics with a `TnError` value carrying `.message` instead of a bare string

## [0.1.0] - 2026-10-09

TypeNative compiles itself: `src/main.ts` builds into a native `typenative` binary that passes the
whole test suite and regenerates its own Go source identically (stage-1/stage-2 bootstrap).

### Added

- **Native compiler**: `npm run build:native` builds `native/typenative` and `native/tsparser`
- **`any` / `unknown` at runtime**: property and index access, truthiness, equality (objects by
  identity), method calls, spreads and conversions to typed values via a small Go runtime
  (`TnGet`, `TnSet`, `TnAs`, …) — no guessed types
- **Language**: object spread, `??=`, `in`, `typeof`, `continue`, optional and destructured
  parameters, constructor parameter properties, `return` inside `try`/`catch`, object type
  aliases and inline object types → Go structs, `Record<K, V>` and dictionaries → Go maps
- **Typing**: contextual types for object/array/function literals, narrowing of `T | undefined`,
  JS truthiness, `??` chains, nullable ternaries, optional chains across calls
- **Library**: `toFixed`, `Math.max(...arr)`, `sort` with comparators, `flat`, typed
  `Object.keys`/`values`, regex `replace` (`/g`, `$1`/`$&`, function replacers), `match`/`split`
  with regexes, `Array.isArray`, `console.warn`, `fs.unlinkSync`, `process.env['X']`
- Tests 33–50

### Changed

- **Go 1.23 or newer is required** (generated code uses `slices`/`maps` iterator helpers)
- `process.platform` reports Node's names (`win32`, `darwin`, `linux`)
- `JSON.stringify` no longer escapes `<`, `>`, `&` (like JS)
- Out-of-range array/string reads give zero values instead of panicking (JS `undefined`)
- Imports and helpers are emitted in sorted order
- Map, Set and Record keep insertion order (like JS); objects are references (Go pointers)

### Fixed

- The test suite never ran (scripts called `bin/index.js`, which has no entry point); it now runs
  through `bin/cli.js`
- Phase 3c regressions (19 tests): AST kind names, missing parent links, `extends` detection
- Main-file top-level variables were invisible to functions
- `spawnSync` with `stdio: 'inherit'` dropped its arguments

## [0.0.21] - 2026-09-06

Self-hosting milestone: the compiler no longer depends on `execa`, `fs-extra`, or `nanoid`, and the
TypeScript parser is decoupled behind an injectable, normalized JSON AST — produced either by the
`typescript` npm package (dev CLI) or by the new Go-native `tsparser` tool (self-hosted binary).
Verified: all 33 test specs transpile identically through both parser paths, and the compiler now
transpiles its own source all the way to `go build`.

### Added

- **`node:fs` mappings**: `readFileSync`, `writeFileSync`, `appendFileSync`, `existsSync`, `mkdirSync`, `readdirSync`, `copyFileSync`, `rmSync` → Go helpers (`TnReadFile`, `TnWriteFile`, …)
- **`node:url` mappings**: `fileURLToPath`, `pathToFileURL`
- **`node:os` mappings**: `platform` (returns `win32`/`darwin`/linux like Node), `homedir`, `tmpdir`
- **`node:child_process` mappings**: sync `exec`/`execSync`/`spawnSync` shaped like Node's `spawnSync` (`{ stdout, stderr, status }`); `{ stdio: 'inherit' }` runs with the parent's stdio (`TnRunInherit`); `{ input }` pipes stdin (`TnExecInput`)
- **`node:readline` mapping**: synchronous `question(prompt)` for interactive native prompts (`TnQuestion`, single buffered stdin reader)
- **`process.env.X`** → `TnGetenv("X")`
- **Go helper registry**: node-stdlib helpers are emitted once into the main output file with correct per-file import scoping (helpers register their Go packages lazily; import lists are computed after function bodies are visited)
- **`tsparser/` Go tool**: parses TypeScript via `github.com/buke/typescript-go-internal` (native Go port of the TypeScript parser — no embedded JS runtime) and emits a normalized JSON AST with TypeScript-API kind and field names
- **`src/parse-node.ts`**: Node adapter producing the identical JSON AST from the `typescript` npm package; verified byte-identical against `tsparser` on all test specs and all compiler sources
- **`src/parse-native.ts`**: self-hosted parser client (spawns the `tsparser` binary, `TYPENATIVE_TSPARSER` env override)
- **Injectable parser**: `transpileToNative(code, { parse, readFile })` — the transpiler no longer imports `typescript`
- **Unbraced `if`/`else if`/`else` statements**: single-statement branches now emit valid Go blocks
- **`%` and `%=` on numbers** → `math.Mod`
- **`./x.js` → `x.ts` import resolution** for ES-style relative specifiers
- **Tests 31–32**: node-stdlib end-to-end spec (fs round-trip, os platform, shell exec) and subprocess/control-flow spec

### Changed

- **CLI entry split**: `bin/cli.js` (npm `bin`) keeps inquirer for interactive Node use; the transpilable core lives in `src/index.ts` (`run`/`createProject`), with `src/main.ts` as the self-hosting entry and `src/prompt.ts` (transpilable sync prompts) replacing inquirer in native builds
- **Transpiler internals**: the `ts` typechecker is replaced by syntactic `typeNodeToText`; node predicates became plain `isX()` kind-string functions; operator tokens map through a kind-name table
- Dropped runtime dependencies: `execa`, `fs-extra`, `nanoid` (replaced by a local `goSafeId`)

## [0.0.20] - 2026-03-16

### Added

- **Spread in array literals**: `[...arr1, ...arr2]` → `append(append([]T{}, arr1...), arr2...)`
- **Rest parameters**: `function(...args: T[])` → Go variadic `func(...args T)`
- **Spread in function calls**: `fn(...args)` → `fn(args...)`
- **Array destructuring**: `const [a, b] = arr` → Go index assignments
- **Object shorthand**: `{ name }` → `{ name: name }` in struct literals
- **Static class members**: `static method()` / `static prop` → `ClassName_method()` / `ClassName_prop` package-level declarations; `ClassName.method()` calls correctly resolve
- **Getters/Setters**: `get prop()` → `Get_prop()` method, `set prop(v)` → `Set_prop(v)` method
- **`for...in` loops**: `for (const k in obj)` → `for k := range obj`
- **`Object.entries()` in `for...of`**: `for (const [k, v] of Object.entries(map))` unwraps to `for k, v := range map`
- **Named function expression IIFEs**: `(function name() { ... })()` → anonymous `func() { ... }()`
- **`process` global**: `process.argv` → `os.Args`, `process.platform` → `runtime.GOOS`, `process.exit()` → `os.Exit()`, `process.cwd()` → `os.Getwd()`
- **`JSON.stringify()` / `JSON.parse()`**: mapped to `encoding/json` `Marshal`/`Unmarshal`
- **`Object.keys()` / `Object.values()` / `Object.entries()`**: map iteration helpers
- **Array methods**: `findIndex`, `every`, `forEach`, `reduce`, `pop`, `shift`, `unshift`, `reverse`, `sort`, `concat`, `flat`, `at`
- **String methods**: `padStart`, `padEnd`, `match`, `matchAll`, `search`, `at`
- **Math methods**: `log`, `log2`, `log10`, `sin`, `cos`, `tan`, `trunc`, `sign`
- **`console.error()`**: maps to `fmt.Fprintln(os.Stderr, ...)`
- **`String()` / `Number()` / `Boolean()`** conversion functions
- **Go reserved words protection**: `getSafeName()` now covers all Go keywords (`break`, `case`, `chan`, `continue`, `default`, `defer`, `else`, `fallthrough`, `for`, `func`, `go`, `goto`, `if`, `import`, `interface`, `map`, `package`, `range`, `return`, `select`, `struct`, `switch`, `type`, `var`)
- **Default import namespaces from npm/local packages**: `import ts from 'typescript'` registers `ts` as a stripped namespace so `ts.method()` → `method()`
- **Better unsupported syntax warnings**: `console.warn` with syntax kind name and source snippet instead of `console.log`
- **Type definitions (`typenative.d.ts`)**: added `findIndex`, `every`, `forEach`, `reduce`, `pop`, `shift`, `unshift`, `reverse`, `sort`, `flat`, `concat`, `at` to `Array`; `padStart`, `padEnd`, `match`, `matchAll`, `search`, `at` to `String`; added `JSON`, `Object`, `Process`, extended `Math` and `Console`

## [0.0.19] - 2026-03-07

### Added

- Module/import support: `import { x } from './file'` transpiled to Go package imports for local TypeScript files
- Node.js built-in module imports: `import { join } from 'node:path'` and similar mapped to corresponding Go standard library packages
- npm package imports: `import { x } from 'pkg'` mapped to Go module imports via `typenative-npm.d.ts` type definitions
- Go package imports: `import { x } from 'go:package'` to import a Go library package
- Named exports: `export function` and `export const` declarations now transpiled correctly

## [0.0.18] - 2026-03-03

### Added

- `Map<K, V>` support: transpiled to Go `map[K]V`; `.set()`, `.get()`, `.has()`, `.delete()`, `.clear()`, `.size` fully supported
- `Set<T>` support: transpiled to Go `map[T]struct{}`; `.add()`, `.has()`, `.delete()`, `.clear()`, `.size` fully supported
- Try/Catch/Finally support: `try/catch/finally` transpiled to Go IIFE with `defer`/`recover` pattern
- `throw new Error("msg")` transpiled to `panic("msg")`; bare `throw expr` transpiled to `panic(expr)`
- `Error` type added to `typenative.d.ts` for IDE type checking in test files
- Closures over mutable state: functions can now capture and mutate variables from outer scopes
- Function type annotations: `() => number`, `(x: number) => string`, etc. transpiled to Go `func(...)` types
- Return type inference for functions and arrow functions: when no explicit return type annotation is present, the transpiler infers the return type from `return` statements
- Expression-body arrow functions now correctly wrap the result as `{ return expr; }` in Go

## [0.0.17] - 2026-02-16

### Added

- Support for ternary expressions (`condition ? a : b`)
- Support for optional chaining (`obj?.prop`, `arr?.[i]`)
- Support for nullish coalescing (`??` operator)
- Support for type aliases (`type X = ...`)
- Support for type assertions (`expr as Type`)
- Support for optional properties (`prop?: Type` in interfaces/types)
- Support for default parameter values (e.g. `function(x = defaultValue)`)
- Support for enum declarations and member access (`enum X { ... }`, `X.Member`)
- Support for array methods: `map`, `filter`, `some`, `find`
- Support for chaining array methods (e.g. `arr.map(...).filter(...).join(...)`)

## [0.0.16] - 2025-02-15

### Added

- RegExp support: regex literals (`/pattern/flags`), `new RegExp()`, `test()`, and `exec()` mapped to Go's `regexp` package
- Universal `toString()` support for numbers, booleans, arrays, and objects

## [0.0.15] - 2025-02-15

### Added

- Classes with constructors, inheritance (`extends`, `super()`), and methods transpiled to Go structs
- Interfaces with method signatures and `extends` transpiled to Go interfaces
- Generics support for functions and classes via Go type parameters
- Async/Await transpiled to Go channels and goroutines
- Promises (`new Promise`) transpiled to channel + goroutine pattern
- `setTimeout` mapped to Go's `time.AfterFunc`
- Nullable types (`T | null`, `T | undefined`) transpiled to Go pointer types
- Object literals transpiled to Go struct literals
- `assert()` function transpiled to `panic` on failure
- `parseInt` and `parseFloat` mapped to Go's `strconv` package
- String methods: `split`, `trim`, `trimStart`, `trimEnd`, `toUpperCase`, `toLowerCase`, `indexOf`, `includes`, `startsWith`, `endsWith`, `replace`, `replaceAll`, `repeat`, `charAt`, `substring`, `slice`, `concat`, `toString`
- Array methods: `join`, `slice`, `toString` (in addition to existing `push`)
- Math methods: `ceil`, `round`, `abs`, `sqrt`, `pow`, `min`, `max` (in addition to existing `random`, `floor`)
- Non-null assertion operator (`!`) support
- Type-aware method dispatch to prevent class methods from being intercepted as built-in string/array methods
- Safe name collision avoidance for Go reserved identifiers
- Automatic Go import management for `fmt`, `math`, `math/rand`, `strings`, `strconv`, `time`

## [0.0.14] - 2025-05-25

### Added

- Project creation with new `--new` command
- Support for functions and arrow functions
- Support for switch statements
- If statements, while loops, and for...of loops for arrays

### Changed

- Replaced shelljs dependency with execa for improved process execution

### Fixed

- Project creation issues

## [0.0.12] - 2025-05-23

### Changed

- Switched transpilation target to Go language

## [0.0.9] - 2024-03-01

### Added

- Basic types support (number, boolean, string, null, any)
- Support for variable declarations
- Support for binary expressions
- Arithmetic, comparison, logical, and increment/decrement operators

## [0.0.1] - 2024-02-24

### Added

- Initial project setup
- Basic project structure

## [0.0.0] - 2022-12-20

### Added

- Initial commit
