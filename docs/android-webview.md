# Android WebView Apps (`@webviewjs/webview`)

TypeNative can compile TypeScript applications written against [`@webviewjs/webview`](desktop-webview.md) into standalone Android applications—either as a ready-to-open **Android Studio / Gradle project** (`--emit-android <dir>`) or directly into a **signed `.apk`** (`--output app.apk`).

The compiled TypeScript program runs as a **pure-Go (`CGO_ENABLED=0`) native binary** packaged inside `lib/<abi>/libtnapp.so`, launched by a lightweight Java `MainActivity` that hosts Android's native `android.webkit.WebView`. No Android NDK or CGO is required.

## Quick Start

### 1. Emit an Android Studio / Gradle Project (Go only, no Android SDK required)

```sh
npx typenative --source examples/android-hello/main.ts \
  --emit-android ./android-app \
  --android-id com.example.hello \
  --android-name "Hello TypeNative"
```

Open `./android-app` in Android Studio or build with `gradle -p ./android-app assembleDebug`.

### 2. Build a Signed APK Directly (requires JDK + Android SDK)

```sh
npx typenative --source examples/android-hello/main.ts \
  --output hello.apk \
  --android-id com.example.hello \
  --android-name "Hello TypeNative" \
  --release
```

Install and view logs on a connected device or emulator:

```sh
adb install -r hello.apk
adb logcat -s TypeNative
```

## Configuration (`android.json` & CLI Flags)

You can generate a starter `android.json` in your project directory with `typenative add android`:

```sh
npx typenative add android
# Or customize defaults:
npx typenative add android --android-id com.example.notes --android-name "Notes"
```

You can configure Android metadata via CLI flags, an `--android-config <file>` JSON file, or both (CLI flags override config values):

```json
{
  "appId": "com.example.notes",
  "appName": "Notes",
  "versionName": "1.0.0",
  "versionCode": 1,
  "minSdk": 24,
  "targetSdk": 35,
  "compileSdk": 35,
  "abis": ["arm64-v8a", "x86_64"],
  "icon": "./assets/icon.png",
  "permissions": ["android.permission.INTERNET"],
  "cleartextTraffic": true,
  "orientation": "unspecified",
  "signing": {
    "keystore": "./release.jks",
    "storePassword": "...",
    "keyAlias": "release",
    "keyPassword": "..."
  }
}
```

| CLI Flag | Description |
| --- | --- |
| `--emit-android <dir>` | Generate a Gradle/Android Studio project with compiled `jniLibs/<abi>/libtnapp.so`. |
| `--output <file.apk>` | Directly compile and sign an Android `.apk` (requires JDK + Android SDK). |
| `--target android` | Build for Android using the configured ABIs (defaults to `arm64-v8a`). |
| `--target android/<arch>` | Build for a specific Android architecture (`arm64`, `arm`, `amd64`, `386`). |
| `--android-id <pkg>` | Reverse-DNS Android application ID (default: `dev.typenative.<name>`). |
| `--android-name <name>` | Display name shown in the Android launcher. |
| `--android-icon <png>` | Path to a PNG launcher icon (a default icon is embedded if omitted). |
| `--android-config <file>` | Path to an `android.json` configuration file. |

## Supported `@webviewjs/webview` API on Android

| Feature | Android Support |
| --- | --- |
| `Application`, `BrowserWindow`, `createWebview` | Full support (hosted in `MainActivity` + `android.webkit.WebView`). |
| `loadUrl`, `loadHtml`, `evaluateScript`, `reload`, `zoom` | Full support. |
| `onIpcMessage`, `expose` | Full support via `@JavascriptInterface` + authenticated loopback bridge. |
| `registerProtocol` | Full support via `WebViewClient.shouldInterceptRequest()`. |
| `Notification` | Full support via `NotificationManager` (with auto-created `NotificationChannel` on API 26+). |
| `openFileDialog` | Full support via `Intent.ACTION_OPEN_DOCUMENT` (copies picked files into writable cache so `node:fs` can read them). |
| `setFullscreen`, `setContentProtection`, `setTitle` | Full support (`IMMERSIVE_STICKY`, `FLAG_SECURE`, `Activity.setTitle`). |
| `enableDevtools` | Enables Chrome DevTools remote inspection (`chrome://inspect`). |
| Local HTTP servers (`node:http`, `node:sqlite`, `node:fs`) | Full support (`cleartextTraffic` is enabled by default for `http://127.0.0.1:<port>`). |
| Desktop menus, tray icons, window positioning/resizing | Safe no-ops on Android. |

## Runtime Environment

`MainActivity` configures the child `libtnapp.so` environment automatically:
- `HOME` (`os.homedir()`) points to the app's private `filesDir`.
- `TMPDIR` (`os.tmpdir()`) points to the app's `cacheDir`.
- `console.log()` and `console.error()` stream directly to Android Logcat under tag `TypeNative`.
- Rotating the device preserves the running Go process and emits `resize` on the `BrowserWindow`.
- Pressing the hardware Back button navigates WebView history before closing the Activity.

## Direct APK Build Prerequisites

Direct `.apk` compilation (`--output app.apk`) runs completely offline with zero Gradle downloads and requires:
1. **JDK 11+** (`javac`, `jar`, `keytool` on `PATH` or via `JAVA_HOME`).
2. **Android SDK** (`ANDROID_HOME` or `ANDROID_SDK_ROOT`) with:
   - At least one platform `platforms/android-XX` (`>= minSdk`, e.g., `android-35`)
   - `build-tools/XX.Y.Z` containing `aapt2`, `d8`, `zipalign`, and `apksigner`

If no `signing` block is specified in `android.json`, TypeNative automatically creates and reuses a debug keystore at `dist/android-debug.keystore` so the APK can be installed immediately with `adb install`.
