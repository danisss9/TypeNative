# Android Hello (`@webviewjs/webview`)

A cross-platform TypeNative WebView app that compiles unchanged for Desktop and Android.

## Emit an Android Studio / Gradle project (no Android SDK required)

```sh
npx typenative --source main.ts --emit-android ./android-project --android-config android.json
```

Open `./android-project` in Android Studio, or build from the command line with Gradle:

```sh
gradle -p ./android-project assembleDebug
```

## Build a signed APK directly (requires JDK + Android SDK)

```sh
npx typenative --source main.ts --output hello.apk --android-config android.json --release
adb install -r hello.apk
adb logcat -s TypeNative
```
