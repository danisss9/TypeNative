# iOS WebView Apps (`@webviewjs/webview`)

TypeNative can compile TypeScript applications written against [`@webviewjs/webview`](desktop-webview.md) into standalone iOS applications—either as a ready-to-open **Xcode project** (`--emit-ios <dir>`, works on Windows, Linux, and macOS) or directly into a **`.ipa` archive / `.app` bundle** (`--output app.ipa` or `--output app.app`, on macOS with Xcode).

Because iOS prohibits spawning child processes inside app bundles, the compiled TypeScript/Go program runs **in-process as a C static library (`libtnapp.a` via `go build -buildmode=c-archive`)** started by a lightweight Swift `ViewController` that hosts Apple's native `WKWebView`. The Swift host and Go runtime communicate over an authenticated loopback TCP NDJSON bridge matching TypeNative's Android architecture.

## Quick Start

### 1. Emit an Xcode Project (Windows, Linux, or macOS — no Xcode required)

```sh
npx typenative --source examples/ios-hello/main.ts \
  --emit-ios ./ios-app \
  --ios-id com.example.hello \
  --ios-name "Hello TypeNative"
```

Open `./ios-app/HelloTypeNative.xcodeproj` in Xcode on macOS. Its `Build Go Runtime` Run Script Build Phase automatically compiles `GoRuntime/` into `libtnapp.a` for the active SDK (`iphoneos` or `iphonesimulator`) and architecture (`arm64` / `x86_64`).

### 2. Build a `.app` or `.ipa` Directly (requires macOS + Xcode)

```sh
# Build for iOS Simulator
npx typenative --source examples/ios-hello/main.ts \
  --output hello.app \
  --ios-id com.example.hello \
  --ios-name "Hello TypeNative"

# Build an iOS .ipa archive
npx typenative --source examples/ios-hello/main.ts \
  --output hello.ipa \
  --ios-id com.example.hello \
  --ios-name "Hello TypeNative" \
  --release
```

## Configuration (`ios.json` & CLI Flags)

You can generate a starter `ios.json` in your project directory with `typenative add ios`:

```sh
npx typenative add ios
# Or customize defaults:
npx typenative add ios --ios-id com.example.notes --ios-name "Notes"
```

You can configure iOS metadata via CLI flags, an `--ios-config <file>` JSON file, or both (CLI flags override config values):

```json
{
  "bundleId": "com.example.notes",
  "appName": "Notes",
  "version": "1.0.0",
  "buildNumber": "1",
  "deploymentTarget": "15.0",
  "sdk": "iphoneos",
  "archs": ["arm64"],
  "deviceFamily": ["iphone", "ipad"],
  "icon": "./assets/icon.png",
  "orientations": ["portrait", "landscapeLeft", "landscapeRight"],
  "allowsArbitraryLoads": true,
  "usageDescriptions": {
    "NSLocalNetworkUsageDescription": "Connects to local app runtime"
  },
  "signing": {
    "teamId": "ABCDE12345",
    "codeSignIdentity": "Apple Development",
    "provisioningProfile": "",
    "exportMethod": "development"
  }
}
```

| CLI Flag | Description |
| --- | --- |
| `--emit-ios <dir>` | Generate an Xcode project (`*.xcodeproj`, Swift `WKWebView` host, `GoRuntime/` + `build-go.sh`). |
| `--output <file.ipa\|file.app>` | Directly compile an iOS `.ipa` archive or `.app` bundle (requires macOS + Xcode). |
| `--target ios` | Target iOS using configured architectures (defaults to `arm64`). |
| `--target ios/<arch>` | Target a specific iOS architecture (`arm64` or `amd64` for x86_64 Simulator). |
| `--ios-id <bundleId>` | Reverse-DNS iOS bundle identifier (default: `dev.typenative.<name>`). |
| `--ios-name <name>` | Display name shown on the iOS Home Screen. |
| `--ios-icon <png>` | Path to a PNG app icon (1024x1024 recommended; a default icon is embedded if omitted). |
| `--ios-config <file>` | Path to an `ios.json` configuration file. |

## Supported `@webviewjs/webview` API on iOS

| Feature | iOS Support |
| --- | --- |
| `Application`, `BrowserWindow`, `createWebview` | Full support (hosted in `ViewController` + `WKWebView`). |
| `loadUrl`, `loadHtml`, `evaluateScript`, `reload`, `zoom` | Full support (`pageZoom` on iOS 14+). |
| `onIpcMessage`, `expose` | Full support via `WKScriptMessageHandler` + authenticated loopback bridge. |
| `registerProtocol` | Full support via `WKURLSchemeHandler`. |
| `Notification` | Full support via `UNUserNotificationCenter`. |
| `openFileDialog` | Full support via `UIDocumentPickerViewController` (copies security-scoped picked files into `Caches/picker/` so `node:fs` can read them). |
| `setFullscreen`, `setContentProtection`, `setTitle` | Full support (`prefersStatusBarHidden`, secure capture-prevention container, `UIViewController.title`). |
| `enableDevtools` | Enables Safari Web Inspector (`WKWebView.isInspectable` on iOS 16.4+). |
| Local HTTP servers (`node:http`, `node:sqlite`, `node:fs`) | Full support (`NSAllowsLocalNetworking` and `NSAllowsArbitraryLoads` are enabled by default). |
| Desktop menus, tray icons, window positioning/resizing | Safe no-ops on iOS. |

## Runtime Environment

`ViewController` starts the Go runtime via `TnIosStart(...)` with the app's sandbox directories:
- `HOME` (`os.homedir()`) and the working directory point to the app's `Documents` directory.
- `TMPDIR` (`os.tmpdir()`) points to the app's `Caches` directory.
- `process.platform` returns `'ios'`.
- Device rotation emits `resize` on the `BrowserWindow` with updated dimensions and display scale factor.

## Direct `.ipa` / `.app` Build Prerequisites

Direct `.ipa` and `.app` builds (`--output app.ipa` / `--output app.app`) require:
1. **macOS** with **Xcode** and Xcode Command Line Tools (`xcodebuild`, `xcrun`) installed.
2. **Go** installed on `PATH` (or `/usr/local/go/bin` / `/opt/homebrew/bin`).
3. For signed device `.ipa` exports, configure `signing.teamId` (and optionally `exportMethod` / `provisioningProfile`) in `ios.json`. Without a `signing` block, TypeNative builds an unsigned `.app` (for Simulator) or packages an unsigned `.ipa`.
