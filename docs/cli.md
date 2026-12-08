# CLI Reference

```sh
typenative [options] [file.ts]
typenative add <android|ios> [options]
```

Every option accepts both `--flag value` and `--flag=value`. The entry file can be passed with `--source <file>` or as a single bare positional argument (`typenative main.ts --script`). Unknown options exit with code `2`.

## Commands

| Command | Description |
| --- | --- |
| `add android` | Create an `android.json` configuration file in the current directory (or at `--output <file>`), inferring the default `appName` and `appId` from `package.json` or the directory name. Accepts `--android-id`, `--android-name`, `--android-icon`, and `--output`. Exits with an error if the target file already exists. |
| `add ios` | Create an `ios.json` configuration file in the current directory (or at `--output <file>`), inferring the default `appName` and `bundleId` from `package.json` or the directory name. Accepts `--ios-id`, `--ios-name`, `--ios-icon`, and `--output`. Exits with an error if the target file already exists. |

## Options

| Flag | Mode | Description |
| --- | --- | --- |
| `--source <file>` | build / script | TypeScript entry file (`.ts` or `.tsx`). Relative imports and npm packages are resolved from its directory. |
| `--output <file>` | build | Destination path for the compiled executable. |
| `--script` | run | Compile to `dist/native` (or `dist/native.exe`) and execute immediately with inherited stdio. Omit `--source` to open an editor prompt. |
| `--new` | scaffold | Create a new TypeNative project directory, check Node.js and Go versions (warning and asking to continue if missing or outdated), and automatically run `npm install`. Pass a positional name or omit it to be prompted. |
| `--install-lib [pkg]` | libs | Install a third-party pure-Go library (e.g., `github.com/google/uuid`, `gopkg.in/yaml.v3@v3.0.1`, or `golang.org/x/sync/...`), generate per-library `.d.ts` files under `types/go/`, and update `.typenative/go/`. Can be repeated in one command; omit `[pkg]` to sync/regenerate from `.typenative/go/libs.json`. |
| `--skip-checks` | scaffold / build | Skip Node.js and Go version checks. |
| `--skip-install` | scaffold | Skip running `npm install` after scaffolding a new project (`--new`). |
| `--target <os/arch>` | build | Cross-compile for another OS and architecture (e.g., `linux/amd64`, `linux/arm64`, `darwin/arm64`, `windows/amd64`, `android`, `android/arm64`, `ios`, `ios/arm64`). Run `go tool dist list` for all valid pairs. Not supported with `--script` unless matching the host. |
| `--release` | build / script | Produce a smaller binary by stripping debug symbols and file paths (`-trimpath -ldflags="-s -w"`). |
| `--gui` | build / script | Build as a windowed application on Windows with no console window (`-ldflags=-H=windowsgui`). Ignored on non-Windows targets. |
| `--emit-go <dir>` | build | Write generated Go source files, `go.mod`, embedded assets, and vendored modules to `<dir>` instead of invoking `go build`. You can build manually with `go build -C <dir>`. |
| `--emit-android <dir>` | build | Generate an Android Studio / Gradle WebView project with compiled `jniLibs/<abi>/libtnapp.so` binaries (requires only Go, no Android SDK). |
| `--android-id <pkg>` | build | Reverse-DNS Android application ID (e.g., `com.example.myapp`). |
| `--android-name <name>` | build | Android display name shown in the launcher. |
| `--android-icon <png>` | build | Path to a PNG launcher icon for Android builds. |
| `--android-config <file>` | build | Path to an `android.json` file configuring `appId`, `appName`, `abis`, `permissions`, `minSdk`/`targetSdk`, and release `signing`. |
| `--emit-ios <dir>` | build | Generate an iOS Xcode project (`*.xcodeproj`, Swift `WKWebView` host, `GoRuntime/` + `build-go.sh`) offline on Windows, Linux, or macOS. |
| `--ios-id <bundleId>` | build | Reverse-DNS iOS bundle identifier (e.g., `com.example.myapp`). |
| `--ios-name <name>` | build | iOS display name shown on the Home Screen. |
| `--ios-icon <png>` | build | Path to a PNG app icon for iOS builds (1024x1024 recommended). |
| `--ios-config <file>` | build | Path to an `ios.json` file configuring `bundleId`, `appName`, `deploymentTarget`, `sdk`, `archs`, `orientations`, and `signing`. |
| `--sea-config <file>` | build / script | Embed `node:sea` assets defined in a JSON config file (`{ "assets": { "key": "path" } }`, paths relative to the config file). |
| `--cover` | build / script | Build with Go coverage instrumentation (`-cover -covermode=atomic`) for use with `go:runtime/coverage`. Set `GOCOVERDIR` at runtime to write coverage data on exit. |
| `--profile` | build / script | Instrument the binary to write a Go CPU profile (`runtime/pprof`) on exit to `$TYPENATIVE_CPUPROFILE` (default: `cpu.pprof`). Inspect with `go tool pprof`. |
| `--no-typecheck` | build / script | Skip the TypeScript type-checking pass before transpilation. |
| `--allow-js` | build / script | Compile untyped JavaScript libraries (no `.d.ts`). Untyped code runs on dynamic values and is slower than TypeScript, so each untyped file compiled prints a warning. JavaScript with type declarations compiles without the flag. |
| `-h`, `--help` | info | Print usage information and exit. |
| `-v`, `--version` | info | Print the TypeNative version and exit. |

## Common Workflows

### Installing Third-Party Go Libraries (`--install-lib`)

Install pure-Go modules from the Go ecosystem and generate automatic `.d.ts` declarations for TypeScript and VS Code:

```sh
# Install latest version of a Go package
npx typenative --install-lib github.com/google/uuid

# Pin a specific version
npx typenative --install-lib gopkg.in/yaml.v3@v3.0.1

# Install all non-internal library subpackages of a module
npx typenative --install-lib golang.org/x/sync/...

# Restore/regenerate types/go/ and metadata from .typenative/go/libs.json after cloning
npx typenative --install-lib
```

Generated declarations live under `types/go/<import-path>.d.ts` (automatically picked up by TypeNative's default `tsconfig.json`) and Go module state lives under `.typenative/go/`. See [Go Interoperability](go-interop.md#third-party-go-libraries---install-lib) for details.

### Cross-compilation

Build a stripped Linux ARM64 binary from macOS, Windows, or Linux:

```sh
npx typenative --source main.ts --output bin/app-linux-arm64 --target linux/arm64 --release
```

Because TypeNative's runtime and vendored Go dependencies are pure Go (no cgo), cross-compilation works out of the box across platforms.

### Inspecting generated Go (`--emit-go`)

```sh
npx typenative --source main.ts --emit-go ./out-go
go build -C ./out-go -o ../myapp
```

This is useful for debugging, auditing generated code, or integrating with custom Go build pipelines.

### Embedding Single Executable Application assets (`--sea-config`)

Create a `sea-config.json`:

```json
{
  "assets": {
    "template": "./assets/index.html",
    "config": "./config.json"
  }
}
```

Build with `--sea-config`:

```sh
npx typenative --source main.ts --output ./bin/app --sea-config sea-config.json
```

At runtime, read embedded assets using `node:sea` (`getAsset`, `getRawAsset`, `getAssetAsBlob`).

### CPU Profiling (`--profile`)

```sh
npx typenative --source main.ts --output ./app --profile
TYPENATIVE_CPUPROFILE=run.pprof ./app
go tool pprof -top -cum ./app run.pprof
```

Combine with `--emit-go` if you want to inspect the exact Go lines referenced in the profile.

### Code Coverage (`--cover`)

```sh
npx typenative --source main.ts --output ./app --cover
mkdir -p covdata
GOCOVERDIR=covdata ./app
go tool covdata percent -i=covdata
```

### Desktop GUI Applications (`--gui`)

```sh
npx typenative --source app.ts --output ./app.exe --gui --release
```

See [Desktop Apps (`@webviewjs/webview`)](desktop-webview.md) for details.

### Adding Mobile Configuration (`add android` / `add ios`)

Scaffold a starter `android.json` or `ios.json` in your project directory:

```sh
# Create android.json (infers appName and appId from package.json or folder name)
npx typenative add android

# Or specify metadata / custom path
npx typenative add android --android-id com.example.app --android-name "My App"

# Create ios.json (infers appName and bundleId from package.json or folder name)
npx typenative add ios

# Or specify metadata / custom path
npx typenative add ios --ios-id com.example.app --ios-name "My App" --output config/ios.json
```

If the target file already exists, `typenative add` exits with an error instead of overwriting it.

### Android WebView Applications (`--emit-android` / `--output app.apk`)

```sh
# Emit a Gradle / Android Studio project (Go only, no Android SDK required)
npx typenative --source app.ts --emit-android ./android-app --android-id com.example.app

# Build a signed APK directly (requires JDK + Android SDK)
npx typenative --source app.ts --output ./app.apk --android-id com.example.app --release
```

See [Android WebView Apps (`@webviewjs/webview`)](android-webview.md) for details.

### iOS WebView Applications (`--emit-ios` / `--output app.ipa`)

```sh
# Emit an Xcode project (works on Windows, Linux, and macOS — no Xcode required)
npx typenative --source app.ts --emit-ios ./ios-app --ios-id com.example.app

# Build a .app (Simulator) or .ipa (Device) directly (requires macOS + Xcode)
npx typenative --source app.ts --output ./app.app --ios-id com.example.app
npx typenative --source app.ts --output ./app.ipa --ios-id com.example.app --release
```

See [iOS WebView Apps (`@webviewjs/webview`)](ios-webview.md) for details.

## Diagnostics, Line Directives, and Exit Codes

- **Type errors:** Reported before transpilation in standard TypeScript format (`main.ts:4:7: error TS2322: ...`) with exit code `1`.
- **Unsupported syntax:** Reported with exact source locations (`main.ts:2:1: error: Unsupported syntax: ...`) and exit code `1` before invoking Go.
- **Go build errors & runtime panics:** Generated Go files include `/*line file.ts:line:col*/` directives so `go build` diagnostics and runtime panic stack traces point back to your `.ts` files and line numbers.
- **Script exit codes:** In `--script` mode, the CLI exits with the exact exit code returned by your compiled program.
- **CLI argument errors:** Invalid flags or missing option values exit with code `2`.
