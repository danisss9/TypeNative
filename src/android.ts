// Android WebView application project emitter (--emit-android) and direct APK
// builder (--output app.apk). Kept free of Node-only dependencies so this
// module transpiles cleanly with TypeNative itself.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CapacitorDiscoveryResult,
  emitCordovaAndroidSubproject,
  emitCordovaPublicAssets,
  generateCapacitorBootHtml,
  generateCapacitorConfigJson,
  generateCapacitorPluginsJson,
  toPosixPath
} from './capacitor.js';
import {
  applyProjectCustomizations,
  parseProjectFileList,
  ProjectFileEntry
} from './project-files.js';

export interface AndroidSigningConfig {
  keystore: string;
  storePassword: string;
  keyAlias: string;
  keyPassword: string;
}

export interface AndroidConfig {
  appId: string;
  appName: string;
  versionName: string;
  versionCode: number;
  minSdk: number;
  targetSdk: number;
  compileSdk: number;
  abis: string[];
  icon: string | null;
  permissions: string[];
  cleartextTraffic: boolean;
  orientation: string;
  // Pad the WebView by the system window insets (status/navigation bars) so page
  // content is never drawn underneath them on Android 15+ edge-to-edge builds.
  fitSystemWindows: boolean;
  signing: AndroidSigningConfig | null;
  // Emitted-project customization hooks (paths resolved against the config file).
  templateOverrides: ProjectFileEntry[];
  extraSources: ProjectFileEntry[];
  capacitor: boolean | 'auto';
  capacitorConfig: Record<string, any> | null;
}

export interface AndroidCliOverrides {
  appId: string | null;
  appName: string | null;
  icon: string | null;
  configPath: string | null;
  target: string | null;
  sourcePath: string | null;
  outputPath: string | null;
}

export interface AndroidConfigFileOptions {
  appId: string | null;
  appName: string | null;
  icon: string | null;
  outputPath: string | null;
}

export interface AndroidAbiTarget {
  abi: string;
  goarch: string;
  goarm: string;
}

export interface AndroidCommandResult {
  stdout: string;
  stderr: string;
  status: number;
}

export type AndroidRunCommand = (name: string, args: string[]) => AndroidCommandResult;

// Minimal valid 16x16 indigo PNG icon used when --android-icon is omitted.
const DEFAULT_ICON_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mNITvtIEmIY1TCqYfhqAABsrLoQohLTXQAAAABJRU5ErkJggg==';

export function abiToGoTarget(abi: string): AndroidAbiTarget | null {
  if (abi === 'arm64-v8a') return { abi: 'arm64-v8a', goarch: 'arm64', goarm: '' };
  if (abi === 'armeabi-v7a') return { abi: 'armeabi-v7a', goarch: 'arm', goarm: '7' };
  if (abi === 'x86_64') return { abi: 'x86_64', goarch: 'amd64', goarm: '' };
  if (abi === 'x86') return { abi: 'x86', goarch: '386', goarm: '' };
  return null;
}

export function goArchToAbi(arch: string): string | null {
  if (arch === 'arm64') return 'arm64-v8a';
  if (arch === 'arm') return 'armeabi-v7a';
  if (arch === 'amd64') return 'x86_64';
  if (arch === '386') return 'x86';
  return null;
}

function sanitizePackageSegment(raw: string): string {
  let out = raw.toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (!out || !/^[a-z]/.test(out)) out = 'app' + out;
  return out;
}

function defaultAppBaseName(sourcePath: string | null, outputPath: string | null): string {
  if (outputPath) {
    const base = path.basename(outputPath).replace(/\.apk$/i, '');
    if (base) return base;
  }
  if (sourcePath) {
    const base = path.basename(sourcePath).replace(/\.(tsx|ts|js)$/i, '');
    if (base && base !== 'main' && base !== 'index') return base;
    const parent = path.basename(path.dirname(path.resolve(sourcePath)));
    if (parent) return parent;
  }
  return 'TypeNativeApp';
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function isValidAppId(id: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(id);
}

export function resolveAndroidConfig(overrides: AndroidCliOverrides): { config: AndroidConfig; error: string } {
  const baseName = defaultAppBaseName(overrides.sourcePath, overrides.outputPath);
  const config: AndroidConfig = {
    appId: `dev.typenative.${sanitizePackageSegment(baseName)}`,
    appName: baseName,
    versionName: '1.0.0',
    versionCode: 1,
    minSdk: 24,
    targetSdk: 35,
    compileSdk: 35,
    abis: ['arm64-v8a'],
    icon: null,
    permissions: ['android.permission.INTERNET'],
    cleartextTraffic: true,
    orientation: 'unspecified',
    fitSystemWindows: true,
    signing: null,
    templateOverrides: [],
    extraSources: [],
    capacitor: 'auto',
    capacitorConfig: null
  };

  let abisFromConfig = false;
  if (overrides.configPath) {
    let configFile = overrides.configPath;
    if (!path.isAbsolute(configFile) && !fs.existsSync(configFile) && overrides.sourcePath) {
      const besideEntry = path.resolve(path.dirname(path.resolve(overrides.sourcePath)), configFile);
      if (fs.existsSync(besideEntry)) configFile = besideEntry;
    }
    let raw: Record<string, any>;
    try {
      raw = JSON.parse(fs.readFileSync(configFile, 'utf-8'));
    } catch (err) {
      return { config, error: `--android-config ${configFile} is not readable JSON: ${(err as Error).message}` };
    }
    const configDir = path.dirname(path.resolve(configFile));
    if (typeof raw.appId === 'string' && raw.appId.trim()) config.appId = raw.appId.trim();
    if (typeof raw.appName === 'string' && raw.appName.trim()) config.appName = raw.appName.trim();
    if (typeof raw.versionName === 'string' && raw.versionName.trim()) config.versionName = raw.versionName.trim();
    if (typeof raw.versionCode === 'number' && raw.versionCode > 0) config.versionCode = Math.floor(raw.versionCode);
    if (typeof raw.minSdk === 'number' && raw.minSdk >= 21) config.minSdk = Math.floor(raw.minSdk);
    if (typeof raw.targetSdk === 'number' && raw.targetSdk >= config.minSdk) config.targetSdk = Math.floor(raw.targetSdk);
    if (typeof raw.compileSdk === 'number' && raw.compileSdk >= config.targetSdk) config.compileSdk = Math.floor(raw.compileSdk);
    if (typeof raw.cleartextTraffic === 'boolean') config.cleartextTraffic = raw.cleartextTraffic;
    if (typeof raw.orientation === 'string' && raw.orientation.trim()) config.orientation = raw.orientation.trim();
    if (typeof raw.fitSystemWindows === 'boolean') config.fitSystemWindows = raw.fitSystemWindows;
    if (typeof raw.capacitor === 'boolean') {
      config.capacitor = raw.capacitor;
    } else if (raw.capacitor === 'auto') {
      config.capacitor = 'auto';
    }
    if (raw.capacitorConfig && typeof raw.capacitorConfig === 'object' && !Array.isArray(raw.capacitorConfig)) {
      config.capacitorConfig = raw.capacitorConfig as Record<string, any>;
    }
    if (typeof raw.icon === 'string' && raw.icon.trim()) {
      config.icon = path.resolve(configDir, raw.icon.trim());
    }
    const overrideFiles = parseProjectFileList(raw.templateOverrides, configDir, 'templateOverrides');
    if (overrideFiles.error) return { config, error: overrideFiles.error };
    config.templateOverrides = overrideFiles.list;
    const extraFiles = parseProjectFileList(raw.extraSources, configDir, 'extraSources');
    if (extraFiles.error) return { config, error: extraFiles.error };
    config.extraSources = extraFiles.list;
    if (Array.isArray(raw.abis) && raw.abis.length > 0) {
      const parsedAbis: string[] = [];
      for (const a of raw.abis) {
        if (typeof a === 'string' && a.trim()) parsedAbis.push(a.trim());
      }
      if (parsedAbis.length > 0) {
        config.abis = parsedAbis;
        abisFromConfig = true;
      }
    }
    if (Array.isArray(raw.permissions)) {
      const perms: string[] = [];
      for (const p of raw.permissions) {
        if (typeof p === 'string' && p.trim()) perms.push(p.trim());
      }
      if (perms.length > 0) config.permissions = perms;
    }
    if (raw.signing && typeof raw.signing === 'object') {
      const s = raw.signing as Record<string, any>;
      if (typeof s.keystore === 'string' && typeof s.storePassword === 'string' && typeof s.keyAlias === 'string') {
        config.signing = {
          keystore: path.resolve(configDir, s.keystore),
          storePassword: s.storePassword,
          keyAlias: s.keyAlias,
          keyPassword: typeof s.keyPassword === 'string' ? s.keyPassword : s.storePassword
        };
      } else {
        return { config, error: '--android-config signing requires keystore, storePassword, and keyAlias' };
      }
    }
  }

  // CLI flags override config file
  if (overrides.appId) config.appId = overrides.appId.trim();
  if (overrides.appName) config.appName = overrides.appName.trim();
  if (overrides.icon) config.icon = path.resolve(overrides.icon.trim());

  // If --target android/<arch> was given explicitly and config did not override abis, use that ABI
  if (overrides.target && overrides.target.startsWith('android/') && !abisFromConfig) {
    const arch = overrides.target.split('/')[1];
    const abi = goArchToAbi(arch);
    if (!abi) {
      return { config, error: `Unsupported Android architecture '${arch}' (expected arm64, arm, amd64, or 386)` };
    }
    config.abis = [abi];
  }

  if (!isValidAppId(config.appId)) {
    return { config, error: `Invalid Android application ID '${config.appId}' (expected reverse-DNS like com.example.myapp)` };
  }
  for (const abi of config.abis) {
    if (!abiToGoTarget(abi)) {
      return { config, error: `Unsupported Android ABI '${abi}' (expected arm64-v8a, armeabi-v7a, x86_64, or x86)` };
    }
  }
  if (!config.permissions.includes('android.permission.INTERNET')) {
    config.permissions.push('android.permission.INTERNET');
  }
  if (config.icon && !fs.existsSync(config.icon)) {
    return { config, error: `Android icon file not found: ${config.icon}` };
  }

  return { config, error: '' };
}

function inferProjectName(targetDir: string): string {
  const pkgPath = path.join(targetDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as Record<string, any>;
      if (typeof raw.name === 'string' && raw.name.trim()) {
        const trimmed = raw.name.trim();
        const slash = trimmed.lastIndexOf('/');
        const name = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
        if (name) return name;
      }
    } catch {
      /* ignore unreadable package.json */
    }
  }
  const dirName = path.basename(targetDir);
  return dirName || 'TypeNativeApp';
}

export function createAndroidConfigFile(opts: AndroidConfigFileOptions): { filePath: string; error: string } {
  const filePath = opts.outputPath && opts.outputPath.trim() ? opts.outputPath.trim() : 'android.json';
  if (fs.existsSync(filePath)) {
    return { filePath, error: `${filePath} already exists` };
  }
  const targetDir = path.dirname(path.resolve(filePath));
  const baseName = inferProjectName(targetDir);
  const appName = opts.appName && opts.appName.trim() ? opts.appName.trim() : baseName;
  const appId =
    opts.appId && opts.appId.trim()
      ? opts.appId.trim()
      : `dev.typenative.${sanitizePackageSegment(baseName)}`;

  if (!isValidAppId(appId)) {
    return {
      filePath,
      error: `Invalid Android application ID '${appId}' (expected reverse-DNS like com.example.myapp)`
    };
  }

  const icon = opts.icon && opts.icon.trim() ? opts.icon.trim() : null;
  const base = {
    appId,
    appName,
    versionName: '1.0.0',
    versionCode: 1,
    minSdk: 24,
    targetSdk: 35,
    compileSdk: 35,
    abis: ['arm64-v8a'],
    permissions: ['android.permission.INTERNET'],
    cleartextTraffic: true,
    orientation: 'unspecified',
    fitSystemWindows: true
  };
  const content = icon
    ? JSON.stringify({ ...base, icon }, null, 2) + '\n'
    : JSON.stringify(base, null, 2) + '\n';

  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(filePath, content);
  return { filePath, error: '' };
}

function generateAndroidManifest(cfg: AndroidConfig): string {
  const permLines = cfg.permissions.map((p) => `    <uses-permission android:name="${xmlEscape(p)}" />`).join('\n');
  const cleartextAttr = cfg.cleartextTraffic ? 'true' : 'false';
  const orientAttr = cfg.orientation !== 'unspecified' ? `\n            android:screenOrientation="${xmlEscape(cfg.orientation)}"` : '';
  return `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="${xmlEscape(cfg.appId)}"
    android:versionCode="${cfg.versionCode}"
    android:versionName="${xmlEscape(cfg.versionName)}">

    <uses-sdk android:minSdkVersion="${cfg.minSdk}" android:targetSdkVersion="${cfg.targetSdk}" />
${permLines}

    <application
        android:label="@string/app_name"
        android:icon="@mipmap/ic_launcher"
        android:theme="@style/AppTheme"
        android:extractNativeLibs="true"
        android:usesCleartextTraffic="${cleartextAttr}"
        android:hardwareAccelerated="true">
        <activity
            android:name=".MainActivity"
            android:exported="true"${orientAttr}
            android:configChanges="orientation|screenSize|screenLayout|smallestScreenSize|keyboardHidden">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`;
}

function generateStringsXml(cfg: AndroidConfig): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">${xmlEscape(cfg.appName)}</string>
</resources>
`;
}

function generateStylesXml(): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme" parent="android:Theme.DeviceDefault.NoActionBar" />
</resources>
`;
}

function generateSettingsGradle(cfg: AndroidConfig): string {
  return `rootProject.name = "${cfg.appName.replace(/"/g, '\\"')}"
include ':app'
`;
}

function generateRootBuildGradle(): string {
  return `buildscript {
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        classpath 'com.android.tools.build:gradle:8.7.0'
    }
}

allprojects {
    repositories {
        google()
        mavenCentral()
    }
}
`;
}

function generateGradleProperties(): string {
  return `org.gradle.jvmargs=-Xmx2048m
android.useAndroidX=false
`;
}

function generateAppBuildGradle(cfg: AndroidConfig): string {
  const abiList = cfg.abis.map((a) => `'${a}'`).join(', ');
  return `apply plugin: 'com.android.application'

android {
    namespace '${cfg.appId}'
    compileSdk ${cfg.compileSdk}

    defaultConfig {
        applicationId '${cfg.appId}'
        minSdk ${cfg.minSdk}
        targetSdk ${cfg.targetSdk}
        versionCode ${cfg.versionCode}
        versionName '${cfg.versionName}'
        ndk {
            abiFilters ${abiList}
        }
    }

    packagingOptions {
        jniLibs {
            useLegacyPackaging = true
        }
    }

    compileOptions {
        sourceCompatibility JavaVersion.VERSION_1_8
        targetCompatibility JavaVersion.VERSION_1_8
    }
}
`;
}

function generateMainActivityJava(cfg: AndroidConfig): string {
  // Android 15 (targetSdk 35) always draws the window edge-to-edge, so the
  // WebView is laid out underneath the translucent status and navigation bars.
  // CSS env(safe-area-inset-*) is unreliable inside the Android WebView, so the
  // shell pads the WebView with the platform system window insets instead.
  // Recomputed from scratch on every dispatch (rotation, bars shown/hidden,
  // IME), so the padding never accumulates.
  const windowInsetsImport = cfg.fitSystemWindows ? '\nimport android.view.WindowInsets;' : '';
  const windowInsetsListener = cfg.fitSystemWindows
    ? `
        // Keep page content clear of the system status/navigation bars (see
        // android.json "fitSystemWindows"). Immersive fullscreen hides the
        // bars, which drives the insets to zero, so the same listener also
        // restores edge-to-edge content while fullscreen is active.
        webView.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                v.setPadding(
                    insets.getSystemWindowInsetLeft(),
                    insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(),
                    insets.getSystemWindowInsetBottom()
                );
                return insets;
            }
        });
        webView.requestApplyInsets();`
    : '';

  return `package ${cfg.appId};

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.View;
import android.view.ViewTreeObserver;
import android.view.WindowManager;${windowInsetsImport}
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

public class MainActivity extends Activity {
    private static final String TAG = "TypeNative";
    private static final String NOTIF_CHANNEL_ID = "typenative_default";
    private static final int FILE_PICKER_REQUEST = 41001;
    private static final int FILE_CHOOSER_REQUEST = 41002;

    private WebView webView;
    private ServerSocket serverSocket;
    private Socket bridgeSocket;
    private OutputStream bridgeOut;
    private final Object writeLock = new Object();
    private Process goProcess;
    private String authToken;

    private volatile double activeWindowId = 1;
    private volatile String ipcName = "ipc";
    private volatile String currentUrl = "";
    private final Set<String> registeredProtocols = new HashSet<String>();
    private final List<String> initScripts = new ArrayList<String>();
    private final AtomicLong nextReqId = new AtomicLong(1);
    private final ConcurrentHashMap<Long, ProtocolWaiter> protocolWaiters = new ConcurrentHashMap<Long, ProtocolWaiter>();
    private volatile long pendingFileDialogReqId = -1;
    private volatile boolean destroyed = false;
    // Page-originated HTML file inputs (<input type=file>) arrive through
    // WebChromeClient.onShowFileChooser(); the shell resolves the callback
    // itself instead of routing the pick through the Go side.
    private volatile ValueCallback<Uri[]> pendingFileChooserCallback = null;
    private volatile boolean pendingFileChooserSave = false;

    private static class ProtocolWaiter {
        final CountDownLatch latch = new CountDownLatch(1);
        int status = 504;
        String mime = "text/plain";
        Map<String, String> headers = new HashMap<String, String>();
        byte[] body = new byte[0];
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);

        webView.addJavascriptInterface(new JsIpcBridge(), "__tnAndroidIpc");
        webView.setWebChromeClient(new WebChromeClient() {
            // Plain HTML <input type=file> / <label for=file> would otherwise be
            // dead in the WebView: the default WebChromeClient never overrides
            // onShowFileChooser().
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                return showPageFileChooser(callback, params);
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                currentUrl = url != null ? url : "";
                injectBootstrapScripts();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                currentUrl = url != null ? url : "";
                injectBootstrapScripts();
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return null;
                String rawUrl = uri.toString();
                String matchedScheme = matchCustomProtocol(uri, rawUrl);
                if (matchedScheme == null) return null;
                return fetchCustomProtocol(matchedScheme, rawUrl, request.getMethod());
            }
        });

        setContentView(webView);${windowInsetsListener}
        webView.getViewTreeObserver().addOnGlobalLayoutListener(new ViewTreeObserver.OnGlobalLayoutListener() {
            private int lastW = -1;
            private int lastH = -1;
            @Override
            public void onGlobalLayout() {
                // Content size, so a system-bar inset change (which does not
                // resize the view) still emits a fresh metrics event.
                int w = webView.getWidth() - webView.getPaddingLeft() - webView.getPaddingRight();
                int h = webView.getHeight() - webView.getPaddingTop() - webView.getPaddingBottom();
                if (w > 0 && h > 0 && (w != lastW || h != lastH)) {
                    lastW = w;
                    lastH = h;
                    sendMetrics(w, h);
                }
            }
        });

        startBridgeAndGoRuntime();
    }

    private String matchCustomProtocol(Uri uri, String rawUrl) {
        String scheme = uri.getScheme();
        if (scheme == null) return null;
        String lower = scheme.toLowerCase(Locale.US);
        synchronized (registeredProtocols) {
            if (registeredProtocols.contains(lower)) {
                return lower;
            }
            if ("http".equals(lower) || "https".equals(lower)) {
                String host = uri.getHost();
                if (host != null) {
                    String hostLower = host.toLowerCase(Locale.US);
                    for (String proto : registeredProtocols) {
                        if (hostLower.startsWith(proto + ".")) {
                            return proto;
                        }
                    }
                }
            }
        }
        return null;
    }

    private WebResourceResponse fetchCustomProtocol(String scheme, String rawUrl, String method) {
        long reqId = nextReqId.getAndIncrement();
        ProtocolWaiter waiter = new ProtocolWaiter();
        protocolWaiters.put(reqId, waiter);
        try {
            JSONObject msg = new JSONObject();
            msg.put("type", "protocolReq");
            msg.put("reqId", reqId);
            msg.put("windowId", activeWindowId);
            msg.put("scheme", scheme);
            msg.put("url", rawUrl);
            msg.put("method", method != null ? method : "GET");
            sendBridgeMessage(msg);
            waiter.latch.await(15, TimeUnit.SECONDS);
        } catch (Exception e) {
            Log.e(TAG, "Protocol intercept error", e);
        } finally {
            protocolWaiters.remove(reqId);
        }
        String mimeType = waiter.mime;
        String encoding = "utf-8";
        int semi = mimeType.indexOf(';');
        if (semi >= 0) {
            mimeType = mimeType.substring(0, semi).trim();
        }
        WebResourceResponse resp = new WebResourceResponse(
            mimeType,
            encoding,
            new ByteArrayInputStream(waiter.body)
        );
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            resp.setStatusCodeAndReasonPhrase(waiter.status, waiter.status >= 400 ? "Error" : "OK");
            if (!waiter.headers.isEmpty()) {
                resp.setResponseHeaders(waiter.headers);
            }
        }
        return resp;
    }

    private void injectBootstrapScripts() {
        String nameJson = JSONObject.quote(ipcName);
        String ipcStub = "(function(){var n=" + nameJson + ";if(!window[n]){window[n]={postMessage:function(m){window.__tnAndroidIpc.postMessage(typeof m==='string'?m:JSON.stringify(m));}};}})();";
        final List<String> toRun = new ArrayList<String>();
        toRun.add(ipcStub);
        synchronized (initScripts) {
            toRun.addAll(initScripts);
        }
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (destroyed || webView == null) return;
                for (String js : toRun) {
                    webView.evaluateJavascript(js, null);
                }
            }
        });
    }

    private class JsIpcBridge {
        @JavascriptInterface
        public void postMessage(String body) {
            try {
                JSONObject msg = new JSONObject();
                msg.put("type", "ipc");
                msg.put("windowId", activeWindowId);
                msg.put("body", body != null ? body : "");
                msg.put("uri", currentUrl);
                sendBridgeMessage(msg);
            } catch (Exception e) {
                Log.e(TAG, "Failed to forward IPC message", e);
            }
        }
    }

    private static String generateToken() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        StringBuilder sb = new StringBuilder(64);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private void startBridgeAndGoRuntime() {
        authToken = generateToken();
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    serverSocket = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
                    int port = serverSocket.getLocalPort();
                    launchGoBinary("127.0.0.1:" + port);

                    Socket sock = serverSocket.accept();
                    BufferedReader reader = new BufferedReader(new InputStreamReader(sock.getInputStream(), StandardCharsets.UTF_8));
                    String firstLine = reader.readLine();
                    if (firstLine == null) {
                        sock.close();
                        return;
                    }
                    JSONObject auth = new JSONObject(firstLine);
                    if (!"auth".equals(auth.optString("type")) || !authToken.equals(auth.optString("token"))) {
                        Log.e(TAG, "Rejected unauthorized bridge connection");
                        sock.close();
                        return;
                    }
                    synchronized (writeLock) {
                        bridgeSocket = sock;
                        bridgeOut = sock.getOutputStream();
                    }
                    sendMetrics(webView.getWidth(), webView.getHeight());

                    String line;
                    while ((line = reader.readLine()) != null) {
                        if (line.isEmpty()) continue;
                        try {
                            handleBridgeMessage(new JSONObject(line));
                        } catch (Exception ex) {
                            Log.e(TAG, "Bridge message error", ex);
                        }
                    }
                } catch (Exception e) {
                    if (!destroyed) {
                        Log.e(TAG, "Bridge server stopped", e);
                    }
                }
            }
        }, "tn-bridge-server").start();
    }

    private void launchGoBinary(String bridgeAddr) throws Exception {
        String binPath = getApplicationInfo().nativeLibraryDir + "/libtnapp.so";
        File binFile = new File(binPath);
        if (!binFile.exists()) {
            throw new IllegalStateException("Missing native binary: " + binPath);
        }
        ProcessBuilder pb = new ProcessBuilder(binPath);
        Map<String, String> env = pb.environment();
        env.put("HOME", getFilesDir().getAbsolutePath());
        env.put("TMPDIR", getCacheDir().getAbsolutePath());
        env.put("TYPENATIVE_ANDROID_BRIDGE", bridgeAddr);
        env.put("TYPENATIVE_ANDROID_TOKEN", authToken);
        env.put("TYPENATIVE_ANDROID_DATA_DIR", getFilesDir().getAbsolutePath());
        pb.directory(getFilesDir());

        goProcess = pb.start();
        pipeLogs(goProcess.getInputStream(), false);
        pipeLogs(goProcess.getErrorStream(), true);

        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    int code = goProcess.waitFor();
                    Log.i(TAG, "Go runtime exited with code " + code);
                } catch (InterruptedException ignored) {
                }
                if (!destroyed) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            finish();
                        }
                    });
                }
            }
        }, "tn-process-wait").start();
    }

    private void pipeLogs(final InputStream is, final boolean isErr) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) {
                        if (isErr) Log.e(TAG, line);
                        else Log.i(TAG, line);
                    }
                } catch (Exception ignored) {
                }
            }
        }, isErr ? "tn-stderr" : "tn-stdout").start();
    }

    private void sendBridgeMessage(JSONObject msg) {
        final byte[] data = (msg.toString() + "\\n").getBytes(StandardCharsets.UTF_8);
        synchronized (writeLock) {
            if (bridgeOut == null) return;
            try {
                bridgeOut.write(data);
                bridgeOut.flush();
            } catch (Exception e) {
                if (!destroyed) Log.e(TAG, "Bridge write failed", e);
            }
        }
    }

    private void sendMetrics(int w, int h) {
        // Report the content area rather than the padded view size: with
        // fitSystemWindows the WebView is padded by the system status and
        // navigation bars, and the page (window.innerWidth/innerHeight) sees
        // the smaller box.
        WebView measured = webView;
        if (measured != null) {
            w -= measured.getPaddingLeft() + measured.getPaddingRight();
            h -= measured.getPaddingTop() + measured.getPaddingBottom();
        }
        if (w <= 0 || h <= 0) return;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        try {
            JSONObject msg = new JSONObject();
            msg.put("type", "metrics");
            msg.put("windowId", activeWindowId);
            msg.put("width", w);
            msg.put("height", h);
            msg.put("density", dm.density);
            sendBridgeMessage(msg);
        } catch (Exception ignored) {
        }
    }

    private void handleBridgeMessage(final JSONObject msg) {
        String type = msg.optString("type");
        if ("open".equals(type)) {
            activeWindowId = msg.optDouble("windowId", 1);
            String ipc = msg.optString("ipcName", "ipc");
            if (!ipc.isEmpty()) ipcName = ipc;
            JSONArray protos = msg.optJSONArray("protocols");
            if (protos != null) {
                synchronized (registeredProtocols) {
                    for (int i = 0; i < protos.length(); i++) {
                        registeredProtocols.add(protos.optString(i).toLowerCase(Locale.US));
                    }
                }
            }
            JSONArray scripts = msg.optJSONArray("initScripts");
            if (scripts != null) {
                synchronized (initScripts) {
                    for (int i = 0; i < scripts.length(); i++) {
                        initScripts.add(scripts.optString(i));
                    }
                }
            }
            final String title = msg.optString("title", "");
            final String url = msg.optString("url", "");
            final String html = msg.optString("html", "");
            final boolean devtools = msg.optBoolean("devtools", false);
            final boolean fullscreen = msg.optBoolean("fullscreen", false);
            final boolean contentProt = msg.optBoolean("contentProtection", false);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (destroyed) return;
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
                        WebView.setWebContentsDebuggingEnabled(devtools);
                    }
                    if (!title.isEmpty()) setTitle(title);
                    applyFullscreen(fullscreen);
                    applyContentProtection(contentProt);
                    if (!url.isEmpty()) {
                        webView.loadUrl(url);
                    } else if (!html.isEmpty()) {
                        webView.loadDataWithBaseURL("https://typenative.local/", html, "text/html", "UTF-8", null);
                    } else {
                        webView.loadUrl("about:blank");
                    }
                    sendMetrics(webView.getWidth(), webView.getHeight());
                }
            });
        } else if ("navigate".equals(type)) {
            final String url = msg.optString("url", "about:blank");
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed) webView.loadUrl(url);
                }
            });
        } else if ("setHtml".equals(type)) {
            final String html = msg.optString("html", "");
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed) webView.loadDataWithBaseURL("https://typenative.local/", html, "text/html", "UTF-8", null);
                }
            });
        } else if ("eval".equals(type)) {
            final String js = msg.optString("js", "");
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed) webView.evaluateJavascript(js, null);
                }
            });
        } else if ("initScript".equals(type)) {
            final String js = msg.optString("js", "");
            synchronized (initScripts) {
                initScripts.add(js);
            }
        } else if ("reload".equals(type)) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed) webView.reload();
                }
            });
        } else if ("setTitle".equals(type)) {
            final String title = msg.optString("title", "");
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed) setTitle(title);
                }
            });
        } else if ("registerProtocol".equals(type)) {
            String scheme = msg.optString("scheme", "").toLowerCase(Locale.US);
            if (!scheme.isEmpty()) {
                synchronized (registeredProtocols) {
                    registeredProtocols.add(scheme);
                }
            }
        } else if ("protocolRes".equals(type)) {
            long reqId = msg.optLong("reqId", -1);
            ProtocolWaiter waiter = protocolWaiters.get(reqId);
            if (waiter != null) {
                waiter.status = msg.optInt("status", 200);
                waiter.mime = msg.optString("mime", "application/octet-stream");
                JSONObject hdrs = msg.optJSONObject("headers");
                if (hdrs != null) {
                    Iterator<String> keys = hdrs.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        waiter.headers.put(k, hdrs.optString(k));
                    }
                }
                String b64 = msg.optString("bodyBase64", "");
                waiter.body = b64.isEmpty() ? new byte[0] : Base64.decode(b64, Base64.DEFAULT);
                waiter.latch.countDown();
            }
        } else if ("setFullscreen".equals(type)) {
            final boolean fs = msg.optBoolean("fullscreen", false);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed) applyFullscreen(fs);
                }
            });
        } else if ("setContentProtection".equals(type)) {
            final boolean enabled = msg.optBoolean("enabled", false);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed) applyContentProtection(enabled);
                }
            });
        } else if ("setZoom".equals(type)) {
            final int pct = Math.max(10, (int) Math.round(msg.optDouble("scale", 1.0) * 100.0));
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed) webView.setInitialScale(pct);
                }
            });
        } else if ("setWebviewVisibility".equals(type) || "setVisible".equals(type)) {
            final boolean vis = msg.optBoolean("visible", true);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed) webView.setVisibility(vis ? View.VISIBLE : View.GONE);
                }
            });
        } else if ("focusWebview".equals(type) || "focus".equals(type)) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed) webView.requestFocus();
                }
            });
        } else if ("openFileDialog".equals(type)) {
            final long reqId = msg.optLong("reqId", -1);
            final boolean multiple = msg.optBoolean("multiple", false);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    pendingFileDialogReqId = reqId;
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    if (multiple) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    try {
                        startActivityForResult(intent, FILE_PICKER_REQUEST);
                    } catch (Exception e) {
                        sendFileDialogResult(reqId, new ArrayList<String>());
                    }
                }
            });
        } else if ("notification".equals(type)) {
            final long id = msg.optLong("id", 1);
            final String title = msg.optString("title", "");
            final String body = msg.optString("body", "");
            showAndroidNotification((int) id, title, body);
        } else if ("notificationClose".equals(type)) {
            int id = (int) msg.optLong("id", 1);
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(id);
        } else if ("close".equals(type)) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    finish();
                }
            });
        }
    }

    private void applyFullscreen(boolean fs) {
        View decor = getWindow().getDecorView();
        if (fs) {
            decor.setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            );
        } else {
            decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
        }
    }

    private void applyContentProtection(boolean enabled) {
        if (enabled) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        } else {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        }
    }

    private void showAndroidNotification(int id, String title, String body) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(NOTIF_CHANNEL_ID, "Notifications", NotificationManager.IMPORTANCE_DEFAULT);
            nm.createNotificationChannel(ch);
        }
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, NOTIF_CHANNEL_ID)
            : new Notification.Builder(this);
        builder.setContentTitle(title)
            .setContentText(body)
            .setSmallIcon(getApplicationInfo().icon)
            .setAutoCancel(true);
        try {
            nm.notify(id, builder.build());
            JSONObject ev = new JSONObject();
            ev.put("type", "notifEvent");
            ev.put("id", id);
            ev.put("event", "show");
            sendBridgeMessage(ev);
        } catch (Exception e) {
            Log.e(TAG, "Failed to post notification", e);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_PICKER_REQUEST) {
            long reqId = pendingFileDialogReqId;
            pendingFileDialogReqId = -1;
            sendFileDialogResult(reqId, collectPickedPaths(resultCode, data));
        } else if (requestCode == FILE_CHOOSER_REQUEST) {
            ValueCallback<Uri[]> callback = pendingFileChooserCallback;
            boolean save = pendingFileChooserSave;
            pendingFileChooserCallback = null;
            pendingFileChooserSave = false;
            if (callback != null) {
                deliverPageFileChooserResult(callback, save, resultCode, data);
            }
        }
    }

    // Copies every picked content:// URI into app cache and returns the writable
    // local paths, so node:fs can read what the user selected.
    private List<String> collectPickedPaths(int resultCode, Intent data) {
        List<String> paths = new ArrayList<String>();
        if (resultCode != RESULT_OK || data == null) return paths;
        ClipData clip = data.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                String copied = copyUriToCache(clip.getItemAt(i).getUri());
                if (copied != null) paths.add(copied);
            }
        } else if (data.getData() != null) {
            String copied = copyUriToCache(data.getData());
            if (copied != null) paths.add(copied);
        }
        return paths;
    }

    private void deliverPageFileChooserResult(ValueCallback<Uri[]> callback, boolean save, int resultCode, Intent data) {
        if (resultCode != RESULT_OK || data == null) {
            callback.onReceiveValue(null);
            return;
        }
        if (save) {
            // ACTION_CREATE_DOCUMENT hands back the destination document; the
            // renderer writes straight into it.
            Uri target = data.getData();
            callback.onReceiveValue(target != null ? new Uri[] { target } : null);
            return;
        }
        List<String> paths = collectPickedPaths(resultCode, data);
        if (paths.isEmpty()) {
            callback.onReceiveValue(null);
            return;
        }
        Uri[] uris = new Uri[paths.size()];
        for (int i = 0; i < paths.size(); i++) {
            uris[i] = Uri.fromFile(new File(paths.get(i)));
        }
        callback.onReceiveValue(uris);
    }

    private String copyUriToCache(Uri uri) {
        if (uri == null) return null;
        String name = "picked_" + System.currentTimeMillis();
        try (Cursor cursor = getContentResolver().query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String n = cursor.getString(idx);
                    if (n != null && !n.isEmpty()) name = n.replace("/", "_");
                }
            }
        } catch (Exception ignored) {
        }
        File dir = new File(getCacheDir(), "picker");
        dir.mkdirs();
        File dest = new File(dir, name);
        try (InputStream in = getContentResolver().openInputStream(uri);
             FileOutputStream out = new FileOutputStream(dest)) {
            if (in == null) return null;
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
            }
            return dest.getAbsolutePath();
        } catch (Exception e) {
            Log.e(TAG, "Failed to copy picked file", e);
            return null;
        }
    }

    private void sendFileDialogResult(long reqId, List<String> paths) {
        if (reqId < 0) return;
        try {
            JSONObject msg = new JSONObject();
            msg.put("type", "fileDialogRes");
            msg.put("reqId", reqId);
            JSONArray arr = new JSONArray();
            for (String p : paths) arr.put(p);
            msg.put("paths", arr);
            sendBridgeMessage(msg);
        } catch (Exception ignored) {
        }
    }

    // Resolves a page-originated HTML file input. Activity results come back
    // through onActivityResult(FILE_CHOOSER_REQUEST, ...) as file:// URIs.
    private boolean showPageFileChooser(ValueCallback<Uri[]> callback, WebChromeClient.FileChooserParams params) {
        if (callback == null) return false;
        ValueCallback<Uri[]> superseded = pendingFileChooserCallback;
        pendingFileChooserCallback = callback;
        if (superseded != null && superseded != callback) {
            // A second <input> opened while one was pending: cancel the old one.
            superseded.onReceiveValue(null);
        }

        int mode = params != null ? params.getMode() : WebChromeClient.FileChooserParams.MODE_OPEN;
        boolean save = mode == WebChromeClient.FileChooserParams.MODE_SAVE;
        boolean multiple = mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE;
        pendingFileChooserSave = save;
        String[] acceptTypes = normalizeAcceptTypes(params != null ? params.getAcceptTypes() : null);

        Intent intent;
        if (save) {
            intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            String hint = params != null ? params.getFilenameHint() : null;
            if (hint != null && !hint.isEmpty()) intent.putExtra(Intent.EXTRA_TITLE, hint);
        } else {
            intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            if (multiple) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }

        if (acceptTypes.length == 1) {
            intent.setType(acceptTypes[0]);
        } else {
            intent.setType("*/*");
            if (acceptTypes.length > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes);
        }

        try {
            startActivityForResult(intent, FILE_CHOOSER_REQUEST);
            return true;
        } catch (Exception e) {
            Log.e(TAG, "Failed to launch file chooser", e);
            pendingFileChooserCallback = null;
            pendingFileChooserSave = false;
            callback.onReceiveValue(null);
            return false;
        }
    }

    // <input accept> values are MIME types ("image/*") or extensions (".png");
    // ACTION_OPEN_DOCUMENT filters need MIME types.
    private static String[] normalizeAcceptTypes(String[] acceptTypes) {
        if (acceptTypes == null || acceptTypes.length == 0) return new String[0];
        List<String> mimes = new ArrayList<String>();
        for (String raw : acceptTypes) {
            if (raw == null) continue;
            for (String part : raw.split(",")) {
                String accept = part.trim();
                if (accept.isEmpty()) continue;
                if (accept.indexOf('/') < 0) {
                    String ext = accept.startsWith(".") ? accept.substring(1) : accept;
                    String mapped = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase(Locale.US));
                    accept = mapped != null ? mapped : "*/*";
                }
                if ("*/*".equals(accept)) return new String[0];
                if (!mimes.contains(accept)) mimes.add(accept);
            }
        }
        return mimes.toArray(new String[mimes.size()]);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (webView != null) {
            sendMetrics(webView.getWidth(), webView.getHeight());
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        ValueCallback<Uri[]> chooser = pendingFileChooserCallback;
        pendingFileChooserCallback = null;
        pendingFileChooserSave = false;
        if (chooser != null) {
            chooser.onReceiveValue(null);
        }
        try {
            JSONObject msg = new JSONObject();
            msg.put("type", "closed");
            msg.put("windowId", activeWindowId);
            sendBridgeMessage(msg);
        } catch (Exception ignored) {
        }
        if (goProcess != null) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    goProcess.waitFor(500, TimeUnit.MILLISECONDS);
                }
            } catch (InterruptedException ignored) {
            }
            goProcess.destroy();
        }
        try {
            if (bridgeSocket != null) bridgeSocket.close();
        } catch (Exception ignored) {
        }
        try {
            if (serverSocket != null) serverSocket.close();
        } catch (Exception ignored) {
        }
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }
}
`;
}

// Writes a complete Android Studio / Gradle project + compiled jniLibs/<abi>/libtnapp.so
// into projectDir. Works 100% offline without Android SDK or JDK installed.
export function emitAndroidProject(
  projectDir: string,
  cfg: AndroidConfig,
  abiBinaries: Map<string, string>
): void {
  const pkgPath = cfg.appId.split('.').join(path.sep);
  const javaDir = path.join(projectDir, 'app', 'src', 'main', 'java', pkgPath);
  const valuesDir = path.join(projectDir, 'app', 'src', 'main', 'res', 'values');
  const mipmapDir = path.join(projectDir, 'app', 'src', 'main', 'res', 'mipmap-xxxhdpi');

  fs.mkdirSync(javaDir, { recursive: true });
  fs.mkdirSync(valuesDir, { recursive: true });
  fs.mkdirSync(mipmapDir, { recursive: true });

  fs.writeFileSync(path.join(projectDir, 'settings.gradle'), generateSettingsGradle(cfg));
  fs.writeFileSync(path.join(projectDir, 'build.gradle'), generateRootBuildGradle());
  fs.writeFileSync(path.join(projectDir, 'gradle.properties'), generateGradleProperties());
  fs.writeFileSync(path.join(projectDir, 'app', 'build.gradle'), generateAppBuildGradle(cfg));
  fs.writeFileSync(path.join(projectDir, 'app', 'src', 'main', 'AndroidManifest.xml'), generateAndroidManifest(cfg));
  fs.writeFileSync(path.join(valuesDir, 'strings.xml'), generateStringsXml(cfg));
  fs.writeFileSync(path.join(valuesDir, 'styles.xml'), generateStylesXml());
  fs.writeFileSync(path.join(javaDir, 'MainActivity.java'), generateMainActivityJava(cfg));

  const iconDest = path.join(mipmapDir, 'ic_launcher.png');
  if (cfg.icon) {
    fs.copyFileSync(cfg.icon, iconDest);
  } else {
    fs.writeFileSync(iconDest, Buffer.from(DEFAULT_ICON_PNG_BASE64, 'base64'));
  }

  for (const [abi, binPath] of abiBinaries) {
    const jniDir = path.join(projectDir, 'app', 'src', 'main', 'jniLibs', abi);
    fs.mkdirSync(jniDir, { recursive: true });
    fs.copyFileSync(binPath, path.join(jniDir, 'libtnapp.so'));
  }

  applyProjectCustomizations(projectDir, cfg, androidProjectPathVars(cfg));
}

// Placeholders available in android.json "templateOverrides" / "extraSources"
// destinations.
function androidProjectPathVars(cfg: AndroidConfig): Record<string, string> {
  return { appId: cfg.appId, packagePath: cfg.appId.split('.').join('/') };
}

interface AndroidToolchain {
  androidJar: string;
  aapt2: string;
  d8: string;
  zipalign: string;
  apksigner: string;
  javac: string;
  jar: string;
  keytool: string;
}

function findAndroidSdk(): string | null {
  const candidates: string[] = [];
  if (process.env.ANDROID_HOME) candidates.push(process.env.ANDROID_HOME);
  if (process.env.ANDROID_SDK_ROOT) candidates.push(process.env.ANDROID_SDK_ROOT);
  const home = os.homedir();
  if (os.platform() === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    candidates.push(path.join(localAppData, 'Android', 'Sdk'));
  } else if (os.platform() === 'darwin') {
    candidates.push(path.join(home, 'Library', 'Android', 'sdk'));
  } else {
    candidates.push(path.join(home, 'Android', 'Sdk'));
  }
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, 'platforms')) && fs.existsSync(path.join(dir, 'build-tools'))) {
      return dir;
    }
  }
  return null;
}

function compareSemverDesc(a: string, b: string): number {
  const pa = a.split(/[^0-9]+/).filter((x) => x.length > 0).map((x) => Number(x));
  const pb = b.split(/[^0-9]+/).filter((x) => x.length > 0).map((x) => Number(x));
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = i < pa.length ? pa[i] : 0;
    const db = i < pb.length ? pb[i] : 0;
    if (da !== db) return db - da;
  }
  return 0;
}

function sdkToolPath(dir: string, name: string, isWin: boolean): string | null {
  const exts = isWin ? ['.exe', '.bat', ''] : [''];
  for (const ext of exts) {
    const full = path.join(dir, name + ext);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

function jdkToolPath(name: string, isWin: boolean, runCmd: AndroidRunCommand): string | null {
  const exe = isWin ? `${name}.exe` : name;
  if (process.env.JAVA_HOME) {
    const candidate = path.join(process.env.JAVA_HOME, 'bin', exe);
    if (fs.existsSync(candidate)) return candidate;
  }
  const probe = runCmd(name, ['-version']);
  if (probe.status === 0 || (probe.stderr + probe.stdout).length > 0) {
    return name;
  }
  return null;
}

function resolveAndroidToolchain(
  minSdk: number,
  runCmd: AndroidRunCommand
): { toolchain: AndroidToolchain | null; error: string } {
  const isWin = os.platform() === 'win32';
  const sdk = findAndroidSdk();
  if (!sdk) {
    return {
      toolchain: null,
      error:
        'Android SDK not found. Set ANDROID_HOME (or ANDROID_SDK_ROOT) to an Android SDK containing platforms/ and build-tools/, or use --emit-android <dir> to generate a Gradle project without the SDK.'
    };
  }

  // Pick highest installed platform >= minSdk
  const platformsDir = path.join(sdk, 'platforms');
  const platforms = fs.readdirSync(platformsDir).filter((d) => d.startsWith('android-'));
  platforms.sort(compareSemverDesc);
  let androidJar = '';
  for (const p of platforms) {
    const apiNum = Number(p.slice('android-'.length).split(/[^0-9]/)[0]);
    const jarPath = path.join(platformsDir, p, 'android.jar');
    if (apiNum >= minSdk && fs.existsSync(jarPath)) {
      androidJar = jarPath;
      break;
    }
  }
  if (!androidJar) {
    return {
      toolchain: null,
      error: `No Android platform >= API ${minSdk} found in ${platformsDir}. Install one with sdkmanager (e.g. "platforms;android-35").`
    };
  }

  // Pick highest build-tools with aapt2, d8, zipalign, apksigner
  const btRoot = path.join(sdk, 'build-tools');
  const versions = fs.readdirSync(btRoot);
  versions.sort(compareSemverDesc);
  let aapt2: string | null = null;
  let d8: string | null = null;
  let zipalign: string | null = null;
  let apksigner: string | null = null;
  for (const v of versions) {
    const vDir = path.join(btRoot, v);
    const a = sdkToolPath(vDir, 'aapt2', isWin);
    const d = sdkToolPath(vDir, 'd8', isWin);
    const z = sdkToolPath(vDir, 'zipalign', isWin);
    const s = sdkToolPath(vDir, 'apksigner', isWin);
    if (a && d && z && s) {
      aapt2 = a;
      d8 = d;
      zipalign = z;
      apksigner = s;
      break;
    }
  }
  if (!aapt2 || !d8 || !zipalign || !apksigner) {
    return {
      toolchain: null,
      error: `Incomplete Android build-tools in ${btRoot} (need aapt2, d8, zipalign, apksigner). Install with sdkmanager (e.g. "build-tools;35.0.0").`
    };
  }

  const javac = jdkToolPath('javac', isWin, runCmd);
  const jar = jdkToolPath('jar', isWin, runCmd);
  const keytool = jdkToolPath('keytool', isWin, runCmd);
  if (!javac || !jar || !keytool) {
    return {
      toolchain: null,
      error: 'JDK tools (javac, jar, keytool) not found. Install a JDK (11+) and set JAVA_HOME or add its bin/ to PATH.'
    };
  }

  return {
    toolchain: { androidJar, aapt2, d8, zipalign, apksigner, javac, jar, keytool },
    error: ''
  };
}

function invokeTool(tool: string, args: string[], runCmd: AndroidRunCommand): AndroidCommandResult {
  if (os.platform() === 'win32' && tool.toLowerCase().endsWith('.bat')) {
    return runCmd('cmd.exe', ['/c', tool, ...args]);
  }
  return runCmd(tool, args);
}

function collectFilesRecursive(dir: string, suffix: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      for (const child of collectFilesRecursive(full, suffix)) out.push(child);
    } else if (entry.endsWith(suffix)) {
      out.push(full);
    }
  }
  return out;
}

// Compiles a staged Android project directory directly into a signed APK using
// Android SDK CLI tools (aapt2 + javac + d8 + zipalign + apksigner).
export function buildAndroidApk(
  projectDir: string,
  outputApk: string,
  cfg: AndroidConfig,
  runCmd: AndroidRunCommand
): string {
  const resolved = resolveAndroidToolchain(cfg.minSdk, runCmd);
  if (resolved.error || !resolved.toolchain) return resolved.error;
  const tc = resolved.toolchain;

  const buildDir = path.join(projectDir, '.apkbuild');
  fs.rmSync(buildDir, { recursive: true, force: true });
  const genDir = path.join(buildDir, 'gen');
  const classesDir = path.join(buildDir, 'classes');
  const dexDir = path.join(buildDir, 'dex');
  const stageDir = path.join(buildDir, 'stage');
  fs.mkdirSync(genDir, { recursive: true });
  fs.mkdirSync(classesDir, { recursive: true });
  fs.mkdirSync(dexDir, { recursive: true });
  fs.mkdirSync(stageDir, { recursive: true });

  const mainDir = path.join(projectDir, 'app', 'src', 'main');
  const resDir = path.join(mainDir, 'res');
  const manifestPath = path.join(mainDir, 'AndroidManifest.xml');
  const resZip = path.join(buildDir, 'res.zip');
  const unalignedApk = path.join(buildDir, 'unaligned.apk');
  const alignedApk = path.join(buildDir, 'aligned.apk');
  const signedApk = path.join(buildDir, 'signed.apk');

  // 1. Compile Android resources
  let r = invokeTool(tc.aapt2, ['compile', '--dir', resDir, '-o', resZip], runCmd);
  if (r.status !== 0) return `aapt2 compile failed:\n${(r.stderr || r.stdout).trim()}`;

  // 2. Link resources + AndroidManifest.xml -> base APK + R.java
  r = invokeTool(
    tc.aapt2,
    ['link', '-I', tc.androidJar, '--manifest', manifestPath, '-R', resZip, '--auto-add-overlay', '--java', genDir, '-o', unalignedApk],
    runCmd
  );
  if (r.status !== 0) return `aapt2 link failed:\n${(r.stderr || r.stdout).trim()}`;

  // 3. Compile Java sources (MainActivity.java + generated R.java)
  const javaFiles = [
    ...collectFilesRecursive(path.join(mainDir, 'java'), '.java'),
    ...collectFilesRecursive(genDir, '.java')
  ];
  r = invokeTool(
    tc.javac,
    ['--release', '8', '-cp', tc.androidJar, '-d', classesDir, ...javaFiles],
    runCmd
  );
  if (r.status !== 0) return `javac failed:\n${(r.stderr || r.stdout).trim()}`;

  // 4. Convert .class files to classes.dex with d8
  const classFiles = collectFilesRecursive(classesDir, '.class');
  r = invokeTool(
    tc.d8,
    ['--min-api', String(cfg.minSdk), '--lib', tc.androidJar, '--output', dexDir, ...classFiles],
    runCmd
  );
  if (r.status !== 0) return `d8 failed:\n${(r.stderr || r.stdout).trim()}`;

  // 5. Stage classes.dex and lib/<abi>/libtnapp.so and add to unaligned.apk
  fs.copyFileSync(path.join(dexDir, 'classes.dex'), path.join(stageDir, 'classes.dex'));
  const jarEntries: string[] = ['-C', stageDir, 'classes.dex'];
  for (const abi of cfg.abis) {
    const srcLib = path.join(mainDir, 'jniLibs', abi, 'libtnapp.so');
    const dstLibDir = path.join(stageDir, 'lib', abi);
    fs.mkdirSync(dstLibDir, { recursive: true });
    fs.copyFileSync(srcLib, path.join(dstLibDir, 'libtnapp.so'));
    jarEntries.push('-C', stageDir, `lib/${abi}/libtnapp.so`);
  }
  r = invokeTool(tc.jar, ['uf', unalignedApk, ...jarEntries], runCmd);
  if (r.status !== 0) return `jar packaging failed:\n${(r.stderr || r.stdout).trim()}`;

  // 6. Zipalign
  r = invokeTool(tc.zipalign, ['-f', '-p', '4', unalignedApk, alignedApk], runCmd);
  if (r.status !== 0) return `zipalign failed:\n${(r.stderr || r.stdout).trim()}`;

  // 7. Sign APK (release keystore if configured, else reusable debug keystore)
  let keystore = '';
  let storePass = 'android';
  let keyAlias = 'androiddebugkey';
  let keyPass = 'android';
  if (cfg.signing) {
    keystore = cfg.signing.keystore;
    storePass = cfg.signing.storePassword;
    keyAlias = cfg.signing.keyAlias;
    keyPass = cfg.signing.keyPassword;
  } else {
    keystore = path.resolve('dist', 'android-debug.keystore');
    if (!fs.existsSync(keystore)) {
      fs.mkdirSync(path.dirname(keystore), { recursive: true });
      r = invokeTool(
        tc.keytool,
        [
          '-genkeypair',
          '-v',
          '-keystore',
          keystore,
          '-storepass',
          storePass,
          '-alias',
          keyAlias,
          '-keypass',
          keyPass,
          '-keyalg',
          'RSA',
          '-keysize',
          '2048',
          '-validity',
          '10000',
          '-dname',
          'CN=TypeNative Debug,O=TypeNative,C=US'
        ],
        runCmd
      );
      if (r.status !== 0) return `keytool debug keystore creation failed:\n${(r.stderr || r.stdout).trim()}`;
    }
  }

  r = invokeTool(
    tc.apksigner,
    [
      'sign',
      '--ks',
      keystore,
      '--ks-pass',
      `pass:${storePass}`,
      '--ks-key-alias',
      keyAlias,
      '--key-pass',
      `pass:${keyPass}`,
      '--out',
      signedApk,
      alignedApk
    ],
    runCmd
  );
  if (r.status !== 0) return `apksigner failed:\n${(r.stderr || r.stdout).trim()}`;

  const outDir = path.dirname(path.resolve(outputApk));
  if (outDir) fs.mkdirSync(outDir, { recursive: true });
  fs.copyFileSync(signedApk, outputApk);
  return '';
}

// ---------------------------------------------------------------------------
// Opt-in Capacitor runtime host (BridgeActivity + AndroidX + Gradle)
// ---------------------------------------------------------------------------

function generateCapacitorVariablesGradle(cfg: AndroidConfig): string {
  const minSdk = Math.max(23, cfg.minSdk);
  const compileSdk = Math.max(35, cfg.compileSdk);
  const targetSdk = Math.max(35, cfg.targetSdk);
  return `ext {
    minSdkVersion = ${minSdk}
    compileSdkVersion = ${compileSdk}
    targetSdkVersion = ${targetSdk}
    androidxActivityVersion = '1.9.2'
    androidxAppCompatVersion = '1.7.0'
    androidxCoordinatorLayoutVersion = '1.2.0'
    androidxCoreVersion = '1.15.0'
    androidxFragmentVersion = '1.8.4'
    coreSplashScreenVersion = '1.0.1'
    androidxWebkitVersion = '1.12.1'
    junitVersion = '4.13.2'
    androidxJunitVersion = '1.2.1'
    androidxEspressoCoreVersion = '3.6.1'
    cordovaAndroidVersion = '10.1.1'
}
`;
}

function generateCapacitorSettingsGradle(projectDir: string, cap: CapacitorDiscoveryResult): string {
  const lines: string[] = [
    '// DO NOT EDIT THIS FILE! IT IS GENERATED EACH TIME TYPENATIVE EMITS THIS PROJECT.',
    ''
  ];
  for (const p of cap.capacitorPlugins) {
    if (!p.android) continue;
    const rel = toPosixPath(path.relative(projectDir, p.android.srcDir));
    lines.push(`include ':${p.id}'`);
    lines.push(`project(':${p.id}').projectDir = new File('${rel.replace(/'/g, "\\'")}')`);
    lines.push('');
  }
  return lines.join('\n') + '\n';
}

function generateCapacitorRootSettingsGradle(
  cfg: AndroidConfig,
  projectDir: string,
  cap: CapacitorDiscoveryResult
): string {
  const capAndroidRel = toPosixPath(path.relative(projectDir, cap.capacitorAndroidDir!));
  const cordovaLines =
    cap.cordovaPlugins.length > 0
      ? `\ninclude ':capacitor-cordova-android-plugins'\nproject(':capacitor-cordova-android-plugins').projectDir = new File('./capacitor-cordova-android-plugins')\n`
      : '';
  return `rootProject.name = "${cfg.appName.replace(/"/g, '\\"')}"
include ':app'
include ':capacitor-android'
project(':capacitor-android').projectDir = new File('${capAndroidRel.replace(/'/g, "\\'")}')${cordovaLines}
apply from: 'capacitor.settings.gradle'
`;
}

function generateCapacitorRootBuildGradle(): string {
  return `buildscript {
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        classpath 'com.android.tools.build:gradle:8.7.2'
    }
}

apply from: "variables.gradle"

allprojects {
    repositories {
        google()
        mavenCentral()
    }
}
`;
}

function generateCapacitorGradleProperties(hasCordova: boolean): string {
  const jetifier = hasCordova ? '\nandroid.enableJetifier=true' : '';
  return `org.gradle.jvmargs=-Xmx2048m
android.useAndroidX=true${jetifier}
`;
}

function generateCapacitorBuildGradle(cap: CapacitorDiscoveryResult): string {
  const depLines: string[] = [];
  for (const p of cap.capacitorPlugins) {
    if (!p.android) continue;
    depLines.push(`    implementation project(':${p.id}')`);
  }
  return `// DO NOT EDIT THIS FILE! IT IS GENERATED EACH TIME TYPENATIVE EMITS THIS PROJECT.

android {
    compileOptions {
        sourceCompatibility JavaVersion.VERSION_17
        targetCompatibility JavaVersion.VERSION_17
    }
}

dependencies {
${depLines.join('\n')}
}
`;
}

function generateCapacitorAppBuildGradle(cfg: AndroidConfig, hasCordova: boolean): string {
  const abiList = cfg.abis.map((a) => `'${a}'`).join(', ');
  const minSdk = Math.max(23, cfg.minSdk);
  const cordovaDep = hasCordova ? `\n    implementation project(':capacitor-cordova-android-plugins')` : '';
  return `apply plugin: 'com.android.application'

android {
    namespace '${cfg.appId}'
    compileSdk rootProject.ext.compileSdkVersion

    defaultConfig {
        applicationId '${cfg.appId}'
        minSdk ${minSdk}
        targetSdk rootProject.ext.targetSdkVersion
        versionCode ${cfg.versionCode}
        versionName '${cfg.versionName}'
        ndk {
            abiFilters ${abiList}
        }
    }

    packagingOptions {
        jniLibs {
            useLegacyPackaging = true
        }
    }

    compileOptions {
        sourceCompatibility JavaVersion.VERSION_17
        targetCompatibility JavaVersion.VERSION_17
    }
}

dependencies {
    implementation "androidx.appcompat:appcompat:$androidxAppCompatVersion"
    implementation "androidx.coordinatorlayout:coordinatorlayout:$androidxCoordinatorLayoutVersion"
    implementation "androidx.core:core-splashscreen:$coreSplashScreenVersion"
    implementation project(':capacitor-android')${cordovaDep}
}

apply from: 'capacitor.build.gradle'
`;
}

function generateCapacitorStylesXml(): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme" parent="Theme.AppCompat.Light.NoActionBar" />
</resources>
`;
}

function generateCapacitorFilePathsXml(): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<paths xmlns:android="http://schemas.android.com/apk/res/android">
    <external-path name="my_images" path="." />
    <cache-path name="my_cache_images" path="." />
</paths>
`;
}

function generateCapacitorAndroidManifest(
  cfg: AndroidConfig,
  extraPermissions: string[],
  extraAppXml: string[]
): string {
  const allPerms: string[] = [];
  for (const p of cfg.permissions) {
    if (!allPerms.includes(p)) allPerms.push(p);
  }
  for (const p of extraPermissions) {
    if (!allPerms.includes(p)) allPerms.push(p);
  }
  const permLines = allPerms.map((p) => `    <uses-permission android:name="${xmlEscape(p)}" />`).join('\n');
  const cleartextAttr = cfg.cleartextTraffic ? 'true' : 'false';
  const orientAttr = cfg.orientation !== 'unspecified' ? `\n            android:screenOrientation="${xmlEscape(cfg.orientation)}"` : '';
  const extraAppBlock = extraAppXml.length > 0 ? '\n' + extraAppXml.map((x) => '        ' + x).join('\n') : '';

  return `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
${permLines}

    <application
        android:allowBackup="true"
        android:label="@string/app_name"
        android:icon="@mipmap/ic_launcher"
        android:theme="@style/AppTheme"
        android:extractNativeLibs="true"
        android:usesCleartextTraffic="${cleartextAttr}"
        android:hardwareAccelerated="true">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:launchMode="singleTask"${orientAttr}
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>

        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="\${applicationId}.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/file_paths" />
        </provider>${extraAppBlock}
    </application>
</manifest>
`;
}

function generateCapacitorMainActivityJava(cfg: AndroidConfig, hasCordova: boolean): string {
  return `package ${cfg.appId};

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetManager;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.View;
import android.view.ViewTreeObserver;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "TypeNative";
    private static final String NOTIF_CHANNEL_ID = "typenative_default";
    private static final int FILE_PICKER_REQUEST = 41001;
    private static final boolean HAS_CORDOVA = ${hasCordova ? 'true' : 'false'};

    private WebView webView;
    private ServerSocket serverSocket;
    private Socket bridgeSocket;
    private OutputStream bridgeOut;
    private final Object writeLock = new Object();
    private Process goProcess;
    private String authToken;

    private volatile double activeWindowId = 1;
    private volatile String ipcName = "ipc";
    private volatile String currentUrl = "";
    private final Set<String> registeredProtocols = new HashSet<String>();
    private final List<String> initScripts = new ArrayList<String>();
    private final AtomicLong nextReqId = new AtomicLong(1);
    private final AtomicLong htmlSeq = new AtomicLong(1);
    private final ConcurrentHashMap<Long, ProtocolWaiter> protocolWaiters = new ConcurrentHashMap<Long, ProtocolWaiter>();
    private volatile long pendingFileDialogReqId = -1;
    private volatile boolean destroyed = false;
    private volatile boolean webDirSeeded = false;

    private static class ProtocolWaiter {
        final CountDownLatch latch = new CountDownLatch(1);
        int status = 504;
        String mime = "text/plain";
        Map<String, String> headers = new HashMap<String, String>();
        byte[] body = new byte[0];
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        this.webView = this.bridge.getWebView();
        this.webView.addJavascriptInterface(new JsIpcBridge(), "__tnAndroidIpc");
        this.webView.setWebViewClient(new BridgeWebViewClient(this.bridge) {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                currentUrl = url != null ? url : "";
                injectBootstrapScripts();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                currentUrl = url != null ? url : "";
                injectBootstrapScripts();
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request != null ? request.getUrl() : null;
                if (uri != null) {
                    String rawUrl = uri.toString();
                    String matchedScheme = matchCustomProtocol(uri, rawUrl);
                    if (matchedScheme != null) {
                        return fetchCustomProtocol(matchedScheme, rawUrl, request.getMethod());
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }
        });

        this.webView.getViewTreeObserver().addOnGlobalLayoutListener(new ViewTreeObserver.OnGlobalLayoutListener() {
            private int lastW = -1;
            private int lastH = -1;
            @Override
            public void onGlobalLayout() {
                if (webView == null) return;
                // Content size, so a system-bar inset change (which does not
                // resize the view) still emits a fresh metrics event.
                int w = webView.getWidth() - webView.getPaddingLeft() - webView.getPaddingRight();
                int h = webView.getHeight() - webView.getPaddingTop() - webView.getPaddingBottom();
                if (w > 0 && h > 0 && (w != lastW || h != lastH)) {
                    lastW = w;
                    lastH = h;
                    sendMetrics(w, h);
                }
            }
        });

        startBridgeAndGoRuntime();
    }

    // Serve dynamic loadHtml() content through Capacitor's own https://localhost
    // WebViewLocalServer so window.Capacitor, plugins, and origin checks work.
    private void loadDynamicHtmlOnCapacitor(String html) {
        try {
            File tnWebDir = new File(getFilesDir(), "tn_web");
            if (!tnWebDir.exists()) tnWebDir.mkdirs();
            if (HAS_CORDOVA && !webDirSeeded) {
                copyAssetTree("public", tnWebDir);
                webDirSeeded = true;
            }
            File indexFile = new File(tnWebDir, "index.html");
            try (FileOutputStream fos = new FileOutputStream(indexFile)) {
                fos.write(html.getBytes(StandardCharsets.UTF_8));
            }
            this.bridge.setServerBasePath(tnWebDir.getAbsolutePath());
            String baseUrl = this.bridge.getLocalUrl();
            if (baseUrl == null || baseUrl.isEmpty()) baseUrl = "https://localhost";
            if (!baseUrl.endsWith("/")) baseUrl = baseUrl + "/";
            this.webView.loadUrl(baseUrl + "?_tn=" + htmlSeq.getAndIncrement());
        } catch (Exception e) {
            Log.e(TAG, "Failed to load dynamic HTML via Capacitor server", e);
            this.webView.loadDataWithBaseURL("https://localhost/", html, "text/html", "UTF-8", null);
        }
    }

    private void copyAssetTree(String assetPath, File destDir) {
        AssetManager am = getAssets();
        try {
            String[] entries = am.list(assetPath);
            if (entries == null || entries.length == 0) {
                if (assetPath.endsWith("/index.html")) return;
                try (InputStream in = am.open(assetPath);
                     FileOutputStream out = new FileOutputStream(destDir)) {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                return;
            }
            if (!destDir.exists()) destDir.mkdirs();
            for (String entry : entries) {
                copyAssetTree(assetPath + "/" + entry, new File(destDir, entry));
            }
        } catch (Exception ignored) {
        }
    }

    private String matchCustomProtocol(Uri uri, String rawUrl) {
        String scheme = uri.getScheme();
        if (scheme == null) return null;
        String lower = scheme.toLowerCase(Locale.US);
        synchronized (registeredProtocols) {
            if (registeredProtocols.contains(lower)) {
                return lower;
            }
            if ("http".equals(lower) || "https".equals(lower)) {
                String host = uri.getHost();
                if (host != null) {
                    String hostLower = host.toLowerCase(Locale.US);
                    for (String proto : registeredProtocols) {
                        if (hostLower.startsWith(proto + ".")) {
                            return proto;
                        }
                    }
                }
            }
        }
        return null;
    }

    private WebResourceResponse fetchCustomProtocol(String scheme, String rawUrl, String method) {
        long reqId = nextReqId.getAndIncrement();
        ProtocolWaiter waiter = new ProtocolWaiter();
        protocolWaiters.put(reqId, waiter);
        try {
            JSONObject msg = new JSONObject();
            msg.put("type", "protocolReq");
            msg.put("reqId", reqId);
            msg.put("windowId", activeWindowId);
            msg.put("scheme", scheme);
            msg.put("url", rawUrl);
            msg.put("method", method != null ? method : "GET");
            sendBridgeMessage(msg);
            waiter.latch.await(15, TimeUnit.SECONDS);
        } catch (Exception e) {
            Log.e(TAG, "Protocol intercept error", e);
        } finally {
            protocolWaiters.remove(reqId);
        }
        String mimeType = waiter.mime;
        String encoding = "utf-8";
        int semi = mimeType.indexOf(';');
        if (semi >= 0) {
            mimeType = mimeType.substring(0, semi).trim();
        }
        WebResourceResponse resp = new WebResourceResponse(
            mimeType,
            encoding,
            new ByteArrayInputStream(waiter.body)
        );
        resp.setStatusCodeAndReasonPhrase(waiter.status, waiter.status >= 400 ? "Error" : "OK");
        if (!waiter.headers.isEmpty()) {
            resp.setResponseHeaders(waiter.headers);
        }
        return resp;
    }

    private void injectBootstrapScripts() {
        String nameJson = JSONObject.quote(ipcName);
        String ipcStub = "(function(){var n=" + nameJson + ";if(!window[n]){window[n]={postMessage:function(m){window.__tnAndroidIpc.postMessage(typeof m==='string'?m:JSON.stringify(m));}};}})();";
        final List<String> toRun = new ArrayList<String>();
        toRun.add(ipcStub);
        synchronized (initScripts) {
            toRun.addAll(initScripts);
        }
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (destroyed || webView == null) return;
                for (String js : toRun) {
                    webView.evaluateJavascript(js, null);
                }
            }
        });
    }

    private class JsIpcBridge {
        @JavascriptInterface
        public void postMessage(String body) {
            try {
                JSONObject msg = new JSONObject();
                msg.put("type", "ipc");
                msg.put("windowId", activeWindowId);
                msg.put("body", body != null ? body : "");
                msg.put("uri", currentUrl);
                sendBridgeMessage(msg);
            } catch (Exception e) {
                Log.e(TAG, "Failed to forward IPC message", e);
            }
        }
    }

    private static String generateToken() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        StringBuilder sb = new StringBuilder(64);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private void startBridgeAndGoRuntime() {
        authToken = generateToken();
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    serverSocket = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
                    int port = serverSocket.getLocalPort();
                    launchGoBinary("127.0.0.1:" + port);

                    Socket sock = serverSocket.accept();
                    BufferedReader reader = new BufferedReader(new InputStreamReader(sock.getInputStream(), StandardCharsets.UTF_8));
                    String firstLine = reader.readLine();
                    if (firstLine == null) {
                        sock.close();
                        return;
                    }
                    JSONObject auth = new JSONObject(firstLine);
                    if (!"auth".equals(auth.optString("type")) || !authToken.equals(auth.optString("token"))) {
                        Log.e(TAG, "Rejected unauthorized bridge connection");
                        sock.close();
                        return;
                    }
                    synchronized (writeLock) {
                        bridgeSocket = sock;
                        bridgeOut = sock.getOutputStream();
                    }
                    if (webView != null) {
                        sendMetrics(webView.getWidth(), webView.getHeight());
                    }

                    String line;
                    while ((line = reader.readLine()) != null) {
                        if (line.isEmpty()) continue;
                        try {
                            handleBridgeMessage(new JSONObject(line));
                        } catch (Exception ex) {
                            Log.e(TAG, "Bridge message error", ex);
                        }
                    }
                } catch (Exception e) {
                    if (!destroyed) {
                        Log.e(TAG, "Bridge server stopped", e);
                    }
                }
            }
        }, "tn-bridge-server").start();
    }

    private void launchGoBinary(String bridgeAddr) throws Exception {
        String binPath = getApplicationInfo().nativeLibraryDir + "/libtnapp.so";
        File binFile = new File(binPath);
        if (!binFile.exists()) {
            throw new IllegalStateException("Missing native binary: " + binPath);
        }
        ProcessBuilder pb = new ProcessBuilder(binPath);
        Map<String, String> env = pb.environment();
        env.put("HOME", getFilesDir().getAbsolutePath());
        env.put("TMPDIR", getCacheDir().getAbsolutePath());
        env.put("TYPENATIVE_ANDROID_BRIDGE", bridgeAddr);
        env.put("TYPENATIVE_ANDROID_TOKEN", authToken);
        env.put("TYPENATIVE_ANDROID_DATA_DIR", getFilesDir().getAbsolutePath());
        pb.directory(getFilesDir());

        goProcess = pb.start();
        pipeLogs(goProcess.getInputStream(), false);
        pipeLogs(goProcess.getErrorStream(), true);

        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    int code = goProcess.waitFor();
                    Log.i(TAG, "Go runtime exited with code " + code);
                } catch (InterruptedException ignored) {
                }
                if (!destroyed) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            finish();
                        }
                    });
                }
            }
        }, "tn-process-wait").start();
    }

    private void pipeLogs(final InputStream is, final boolean isErr) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) {
                        if (isErr) Log.e(TAG, line);
                        else Log.i(TAG, line);
                    }
                } catch (Exception ignored) {
                }
            }
        }, isErr ? "tn-stderr" : "tn-stdout").start();
    }

    private void sendBridgeMessage(JSONObject msg) {
        final byte[] data = (msg.toString() + "\\n").getBytes(StandardCharsets.UTF_8);
        synchronized (writeLock) {
            if (bridgeOut == null) return;
            try {
                bridgeOut.write(data);
                bridgeOut.flush();
            } catch (Exception e) {
                if (!destroyed) Log.e(TAG, "Bridge write failed", e);
            }
        }
    }

    private void sendMetrics(int w, int h) {
        // Report the content area rather than the padded view size: with
        // fitSystemWindows the WebView is padded by the system status and
        // navigation bars, and the page (window.innerWidth/innerHeight) sees
        // the smaller box.
        WebView measured = webView;
        if (measured != null) {
            w -= measured.getPaddingLeft() + measured.getPaddingRight();
            h -= measured.getPaddingTop() + measured.getPaddingBottom();
        }
        if (w <= 0 || h <= 0) return;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        try {
            JSONObject msg = new JSONObject();
            msg.put("type", "metrics");
            msg.put("windowId", activeWindowId);
            msg.put("width", w);
            msg.put("height", h);
            msg.put("density", dm.density);
            sendBridgeMessage(msg);
        } catch (Exception ignored) {
        }
    }

    private void handleBridgeMessage(final JSONObject msg) {
        String type = msg.optString("type");
        if ("open".equals(type)) {
            activeWindowId = msg.optDouble("windowId", 1);
            String ipc = msg.optString("ipcName", "ipc");
            if (!ipc.isEmpty()) ipcName = ipc;
            JSONArray protos = msg.optJSONArray("protocols");
            if (protos != null) {
                synchronized (registeredProtocols) {
                    for (int i = 0; i < protos.length(); i++) {
                        registeredProtocols.add(protos.optString(i).toLowerCase(Locale.US));
                    }
                }
            }
            JSONArray scripts = msg.optJSONArray("initScripts");
            if (scripts != null) {
                synchronized (initScripts) {
                    for (int i = 0; i < scripts.length(); i++) {
                        initScripts.add(scripts.optString(i));
                    }
                }
            }
            final String title = msg.optString("title", "");
            final String url = msg.optString("url", "");
            final String html = msg.optString("html", "");
            final boolean devtools = msg.optBoolean("devtools", false);
            final boolean fullscreen = msg.optBoolean("fullscreen", false);
            final boolean contentProt = msg.optBoolean("contentProtection", false);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (destroyed || webView == null) return;
                    WebView.setWebContentsDebuggingEnabled(devtools);
                    if (!title.isEmpty()) setTitle(title);
                    applyFullscreen(fullscreen);
                    applyContentProtection(contentProt);
                    if (!url.isEmpty()) {
                        webView.loadUrl(url);
                    } else if (!html.isEmpty()) {
                        loadDynamicHtmlOnCapacitor(html);
                    } else {
                        injectBootstrapScripts();
                    }
                    sendMetrics(webView.getWidth(), webView.getHeight());
                }
            });
        } else if ("navigate".equals(type)) {
            final String url = msg.optString("url", "about:blank");
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed && webView != null) webView.loadUrl(url);
                }
            });
        } else if ("setHtml".equals(type)) {
            final String html = msg.optString("html", "");
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed && webView != null) loadDynamicHtmlOnCapacitor(html);
                }
            });
        } else if ("eval".equals(type)) {
            final String js = msg.optString("js", "");
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed && webView != null) webView.evaluateJavascript(js, null);
                }
            });
        } else if ("initScript".equals(type)) {
            final String js = msg.optString("js", "");
            synchronized (initScripts) {
                initScripts.add(js);
            }
        } else if ("reload".equals(type)) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed && webView != null) webView.reload();
                }
            });
        } else if ("setTitle".equals(type)) {
            final String title = msg.optString("title", "");
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed) setTitle(title);
                }
            });
        } else if ("registerProtocol".equals(type)) {
            String scheme = msg.optString("scheme", "").toLowerCase(Locale.US);
            if (!scheme.isEmpty()) {
                synchronized (registeredProtocols) {
                    registeredProtocols.add(scheme);
                }
            }
        } else if ("protocolRes".equals(type)) {
            long reqId = msg.optLong("reqId", -1);
            ProtocolWaiter waiter = protocolWaiters.get(reqId);
            if (waiter != null) {
                waiter.status = msg.optInt("status", 200);
                waiter.mime = msg.optString("mime", "application/octet-stream");
                JSONObject hdrs = msg.optJSONObject("headers");
                if (hdrs != null) {
                    Iterator<String> keys = hdrs.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        waiter.headers.put(k, hdrs.optString(k));
                    }
                }
                String b64 = msg.optString("bodyBase64", "");
                waiter.body = b64.isEmpty() ? new byte[0] : Base64.decode(b64, Base64.DEFAULT);
                waiter.latch.countDown();
            }
        } else if ("setFullscreen".equals(type)) {
            final boolean fs = msg.optBoolean("fullscreen", false);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed) applyFullscreen(fs);
                }
            });
        } else if ("setContentProtection".equals(type)) {
            final boolean enabled = msg.optBoolean("enabled", false);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed) applyContentProtection(enabled);
                }
            });
        } else if ("setZoom".equals(type)) {
            final int pct = Math.max(10, (int) Math.round(msg.optDouble("scale", 1.0) * 100.0));
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed && webView != null) webView.setInitialScale(pct);
                }
            });
        } else if ("setWebviewVisibility".equals(type) || "setVisible".equals(type)) {
            final boolean vis = msg.optBoolean("visible", true);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed && webView != null) webView.setVisibility(vis ? View.VISIBLE : View.GONE);
                }
            });
        } else if ("focusWebview".equals(type) || "focus".equals(type)) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!destroyed && webView != null) webView.requestFocus();
                }
            });
        } else if ("openFileDialog".equals(type)) {
            final long reqId = msg.optLong("reqId", -1);
            final boolean multiple = msg.optBoolean("multiple", false);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    pendingFileDialogReqId = reqId;
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    if (multiple) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    try {
                        startActivityForResult(intent, FILE_PICKER_REQUEST);
                    } catch (Exception e) {
                        sendFileDialogResult(reqId, new ArrayList<String>());
                    }
                }
            });
        } else if ("notification".equals(type)) {
            final long id = msg.optLong("id", 1);
            final String title = msg.optString("title", "");
            final String body = msg.optString("body", "");
            showAndroidNotification((int) id, title, body);
        } else if ("notificationClose".equals(type)) {
            int id = (int) msg.optLong("id", 1);
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(id);
        } else if ("close".equals(type)) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    finish();
                }
            });
        }
    }

    private void applyFullscreen(boolean fs) {
        View decor = getWindow().getDecorView();
        if (fs) {
            decor.setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            );
        } else {
            decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
        }
    }

    private void applyContentProtection(boolean enabled) {
        if (enabled) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        } else {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        }
    }

    private void showAndroidNotification(int id, String title, String body) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(NOTIF_CHANNEL_ID, "Notifications", NotificationManager.IMPORTANCE_DEFAULT);
            nm.createNotificationChannel(ch);
        }
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, NOTIF_CHANNEL_ID)
            : new Notification.Builder(this);
        builder.setContentTitle(title)
            .setContentText(body)
            .setSmallIcon(getApplicationInfo().icon)
            .setAutoCancel(true);
        try {
            nm.notify(id, builder.build());
            JSONObject ev = new JSONObject();
            ev.put("type", "notifEvent");
            ev.put("id", id);
            ev.put("event", "show");
            sendBridgeMessage(ev);
        } catch (Exception e) {
            Log.e(TAG, "Failed to post notification", e);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_PICKER_REQUEST) {
            long reqId = pendingFileDialogReqId;
            pendingFileDialogReqId = -1;
            List<String> paths = new ArrayList<String>();
            if (resultCode == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null) {
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        String copied = copyUriToCache(clip.getItemAt(i).getUri());
                        if (copied != null) paths.add(copied);
                    }
                } else if (data.getData() != null) {
                    String copied = copyUriToCache(data.getData());
                    if (copied != null) paths.add(copied);
                }
            }
            sendFileDialogResult(reqId, paths);
        }
    }

    private String copyUriToCache(Uri uri) {
        if (uri == null) return null;
        String name = "picked_" + System.currentTimeMillis();
        try (Cursor cursor = getContentResolver().query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String n = cursor.getString(idx);
                    if (n != null && !n.isEmpty()) name = n.replace("/", "_");
                }
            }
        } catch (Exception ignored) {
        }
        File dir = new File(getCacheDir(), "picker");
        dir.mkdirs();
        File dest = new File(dir, name);
        try (InputStream in = getContentResolver().openInputStream(uri);
             FileOutputStream out = new FileOutputStream(dest)) {
            if (in == null) return null;
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
            }
            return dest.getAbsolutePath();
        } catch (Exception e) {
            Log.e(TAG, "Failed to copy picked file", e);
            return null;
        }
    }

    private void sendFileDialogResult(long reqId, List<String> paths) {
        if (reqId < 0) return;
        try {
            JSONObject msg = new JSONObject();
            msg.put("type", "fileDialogRes");
            msg.put("reqId", reqId);
            JSONArray arr = new JSONArray();
            for (String p : paths) arr.put(p);
            msg.put("paths", arr);
            sendBridgeMessage(msg);
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (webView != null) {
            sendMetrics(webView.getWidth(), webView.getHeight());
        }
    }

    @Override
    public void onDestroy() {
        destroyed = true;
        try {
            JSONObject msg = new JSONObject();
            msg.put("type", "closed");
            msg.put("windowId", activeWindowId);
            sendBridgeMessage(msg);
        } catch (Exception ignored) {
        }
        if (goProcess != null) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    goProcess.waitFor(500, TimeUnit.MILLISECONDS);
                }
            } catch (InterruptedException ignored) {
            }
            goProcess.destroy();
        }
        try {
            if (bridgeSocket != null) bridgeSocket.close();
        } catch (Exception ignored) {
        }
        try {
            if (serverSocket != null) serverSocket.close();
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }
}
`;
}

// Writes a Capacitor-hosted Android Studio / Gradle project + jniLibs/<abi>/libtnapp.so
// into projectDir, wiring @capacitor/android and all discovered Capacitor/Cordova plugins.
export function emitCapacitorAndroidProject(
  projectDir: string,
  cfg: AndroidConfig,
  abiBinaries: Map<string, string>,
  cap: CapacitorDiscoveryResult
): void {
  const pkgPath = cfg.appId.split('.').join(path.sep);
  const mainDir = path.join(projectDir, 'app', 'src', 'main');
  const javaDir = path.join(mainDir, 'java', pkgPath);
  const valuesDir = path.join(mainDir, 'res', 'values');
  const xmlDir = path.join(mainDir, 'res', 'xml');
  const mipmapDir = path.join(mainDir, 'res', 'mipmap-xxxhdpi');
  const assetsDir = path.join(mainDir, 'assets');
  const publicDir = path.join(assetsDir, 'public');

  fs.mkdirSync(javaDir, { recursive: true });
  fs.mkdirSync(valuesDir, { recursive: true });
  fs.mkdirSync(xmlDir, { recursive: true });
  fs.mkdirSync(mipmapDir, { recursive: true });
  fs.mkdirSync(publicDir, { recursive: true });

  const hasCordova = cap.cordovaPlugins.length > 0;
  const cordovaResult = emitCordovaAndroidSubproject(projectDir, cap.cordovaPlugins);
  emitCordovaPublicAssets(publicDir, cap.cordovaPlugins, 'android', cap.capacitorAndroidDir);

  fs.writeFileSync(path.join(projectDir, 'variables.gradle'), generateCapacitorVariablesGradle(cfg));
  fs.writeFileSync(path.join(projectDir, 'capacitor.settings.gradle'), generateCapacitorSettingsGradle(projectDir, cap));
  fs.writeFileSync(path.join(projectDir, 'settings.gradle'), generateCapacitorRootSettingsGradle(cfg, projectDir, cap));
  fs.writeFileSync(path.join(projectDir, 'build.gradle'), generateCapacitorRootBuildGradle());
  fs.writeFileSync(path.join(projectDir, 'gradle.properties'), generateCapacitorGradleProperties(hasCordova));
  fs.writeFileSync(path.join(projectDir, 'app', 'capacitor.build.gradle'), generateCapacitorBuildGradle(cap));
  fs.writeFileSync(path.join(projectDir, 'app', 'build.gradle'), generateCapacitorAppBuildGradle(cfg, hasCordova));
  fs.writeFileSync(
    path.join(mainDir, 'AndroidManifest.xml'),
    generateCapacitorAndroidManifest(cfg, cordovaResult.extraManifestPermissions, cordovaResult.extraManifestAppXml)
  );
  fs.writeFileSync(path.join(valuesDir, 'strings.xml'), generateStringsXml(cfg));
  fs.writeFileSync(path.join(valuesDir, 'styles.xml'), generateCapacitorStylesXml());
  fs.writeFileSync(path.join(xmlDir, 'file_paths.xml'), generateCapacitorFilePathsXml());
  fs.writeFileSync(
    path.join(xmlDir, 'config.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<widget version="1.0.0" xmlns="http://www.w3.org/ns/widgets">
  <access origin="*" />
</widget>
`
  );
  fs.writeFileSync(
    path.join(assetsDir, 'capacitor.config.json'),
    generateCapacitorConfigJson(cfg.appId, cfg.appName, null, cfg.capacitorConfig)
  );
  fs.writeFileSync(path.join(assetsDir, 'capacitor.plugins.json'), generateCapacitorPluginsJson(cap.capacitorPlugins));
  fs.writeFileSync(path.join(publicDir, 'index.html'), generateCapacitorBootHtml(cfg.appName, hasCordova));
  fs.writeFileSync(path.join(javaDir, 'MainActivity.java'), generateCapacitorMainActivityJava(cfg, hasCordova));

  const iconDest = path.join(mipmapDir, 'ic_launcher.png');
  if (cfg.icon) {
    fs.copyFileSync(cfg.icon, iconDest);
  } else {
    fs.writeFileSync(iconDest, Buffer.from(DEFAULT_ICON_PNG_BASE64, 'base64'));
  }

  for (const [abi, binPath] of abiBinaries) {
    const jniDir = path.join(mainDir, 'jniLibs', abi);
    fs.mkdirSync(jniDir, { recursive: true });
    fs.copyFileSync(binPath, path.join(jniDir, 'libtnapp.so'));
  }

  applyProjectCustomizations(projectDir, cfg, androidProjectPathVars(cfg));
}

// Builds a Capacitor-hosted Android project into an APK using Gradle (since
// Capacitor + AndroidX dependencies cannot be linked by the offline javac+d8 builder).
export function buildAndroidApkGradle(
  projectDir: string,
  outputApk: string,
  cfg: AndroidConfig,
  release: boolean,
  runCmd: AndroidRunCommand
): string {
  const isWin = os.platform() === 'win32';
  const gradlewLocal = path.join(projectDir, isWin ? 'gradlew.bat' : 'gradlew');
  let gradleCmd = fs.existsSync(gradlewLocal) ? gradlewLocal : isWin ? 'gradle.bat' : 'gradle';

  const probe = invokeTool(gradleCmd, ['--version'], runCmd);
  if (probe.status !== 0 && isWin && gradleCmd === 'gradle.bat') {
    const alt = runCmd('gradle', ['--version']);
    if (alt.status === 0) gradleCmd = 'gradle';
  }
  const verify = invokeTool(gradleCmd, ['--version'], runCmd);
  if (verify.status !== 0) {
    return (
      'Capacitor Android APK builds require Gradle (the offline javac+d8 builder cannot link Capacitor/AndroidX). ' +
      'Install Gradle and add it to PATH, or use --emit-android <dir> and build in Android Studio.'
    );
  }

  const task = release && cfg.signing ? 'assembleRelease' : 'assembleDebug';
  const variant = release && cfg.signing ? 'release' : 'debug';
  const res = invokeTool(gradleCmd, ['-p', projectDir, task], runCmd);
  if (res.status !== 0) {
    return `Gradle ${task} failed:\n${(res.stderr || res.stdout).trim()}`;
  }

  const apkDir = path.join(projectDir, 'app', 'build', 'outputs', 'apk', variant);
  let builtApk = path.join(apkDir, `app-${variant}.apk`);
  if (!fs.existsSync(builtApk) && fs.existsSync(apkDir)) {
    for (const entry of fs.readdirSync(apkDir)) {
      if (entry.endsWith('.apk')) {
        builtApk = path.join(apkDir, entry);
        break;
      }
    }
  }
  if (!fs.existsSync(builtApk)) {
    return `Gradle ${task} succeeded but no APK was found in ${apkDir}`;
  }

  const outDir = path.dirname(path.resolve(outputApk));
  if (outDir) fs.mkdirSync(outDir, { recursive: true });
  fs.copyFileSync(builtApk, outputApk);
  return '';
}
