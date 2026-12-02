# iOS Hello (`@webviewjs/webview`)

A cross-platform TypeNative WebView application demonstrating `expose()` RPC, `onIpcMessage()`, and `Notification` running natively on iOS (`WKWebView` + in-process Go `c-archive` runtime).

## Emit an Xcode Project (Works on Windows, Linux, and macOS)

```sh
npx typenative --source examples/ios-hello/main.ts \
  --emit-ios ./ios-hello-proj \
  --ios-config examples/ios-hello/ios.json \
  --release
```

Open `./ios-hello-proj/HelloTypeNative.xcodeproj` in Xcode on macOS to run on the iOS Simulator or a connected device.

## Build a `.app` or `.ipa` Directly (macOS + Xcode)

```sh
# iOS Simulator .app bundle
npx typenative --source examples/ios-hello/main.ts \
  --output hello.app \
  --ios-config examples/ios-hello/ios.json

# iOS Device .ipa archive
npx typenative --source examples/ios-hello/main.ts \
  --output hello.ipa \
  --ios-config examples/ios-hello/ios.json \
  --release
```
