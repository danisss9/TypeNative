// Automated verification suite for TypeNative opt-in Capacitor runtime host
// (plugin discovery, Cordova compat, Android BridgeActivity & iOS CAPBridgeViewController).
// Run with: node scripts/test-capacitor.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseCliArgs } from '../bin/index.js';
import { discoverCapacitorPlugins, extractStaticProtocolSchemes } from '../bin/capacitor.js';
import { resolveAndroidConfig } from '../bin/android.js';
import { resolveIosConfig } from '../bin/ios.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'bin', 'cli.js');
const TMP = path.join(ROOT, '.cache', 'capacitor-test');

fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });

function step(name) {
  console.log(`\n==> ${name}`);
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

// Helper to scaffold a realistic mock Capacitor + Cordova project
function createMockProject(dir, opts = {}) {
  const deps = {};
  if (opts.withCapRuntime !== false) {
    deps['@capacitor/core'] = '^7.0.0';
    deps['@capacitor/android'] = '^7.0.0';
    deps['@capacitor/ios'] = '^7.0.0';
    writeFile(path.join(dir, 'node_modules/@capacitor/core/package.json'), JSON.stringify({ name: '@capacitor/core', version: '7.0.0' }));
    writeFile(path.join(dir, 'node_modules/@capacitor/android/package.json'), JSON.stringify({ name: '@capacitor/android', version: '7.0.0' }));
    writeFile(path.join(dir, 'node_modules/@capacitor/android/capacitor/build.gradle'), '// mock cap android\n');
    writeFile(path.join(dir, 'node_modules/@capacitor/ios/package.json'), JSON.stringify({ name: '@capacitor/ios', version: '7.0.0' }));
    writeFile(path.join(dir, 'node_modules/@capacitor/ios/Package.swift'), '// swift-tools-version: 5.9\n');
  }

  if (opts.withCapPlugin) {
    deps['@capacitor/device'] = '^7.0.0';
    const pDir = path.join(dir, 'node_modules/@capacitor/device');
    writeFile(
      path.join(pDir, 'package.json'),
      JSON.stringify({
        name: '@capacitor/device',
        version: '7.0.0',
        capacitor: { ios: { src: 'ios' }, android: { src: 'android' } }
      })
    );
    writeFile(
      path.join(pDir, 'android/src/main/java/com/capacitorjs/plugins/device/DevicePlugin.java'),
      `package com.capacitorjs.plugins.device;
import com.getcapacitor.annotation.CapacitorPlugin;
@CapacitorPlugin(name = "Device")
public class DevicePlugin extends Plugin {}
`
    );
    writeFile(
      path.join(pDir, 'ios/Sources/DevicePlugin/DevicePlugin.swift'),
      `import Capacitor
@objc(DevicePlugin)
public class DevicePlugin: CAPPlugin, CAPBridgedPlugin {}
`
    );
    if (!opts.podOnly) {
      writeFile(
        path.join(pDir, 'Package.swift'),
        `// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "CapacitorDevice",
    products: [.library(name: "CapacitorDevice", targets: ["DevicePlugin"])]
)
`
      );
    }
    writeFile(
      path.join(pDir, 'CapacitorDevice.podspec'),
      `Pod::Spec.new do |s|\n  s.name = 'CapacitorDevice'\nend\n`
    );
  }

  if (opts.withCordovaPlugin) {
    deps['cordova-plugin-sample'] = '^1.0.0';
    const cDir = path.join(dir, 'node_modules/cordova-plugin-sample');
    writeFile(path.join(cDir, 'package.json'), JSON.stringify({ name: 'cordova-plugin-sample', version: '1.0.0' }));
    writeFile(path.join(cDir, 'www/sample.js'), 'module.exports = { ping: function() { return "pong"; } };\n');
    writeFile(path.join(cDir, 'src/android/SamplePlugin.java'), 'package org.example.sample; public class SamplePlugin {}\n');
    writeFile(path.join(cDir, 'src/ios/SamplePlugin.swift'), 'class SamplePlugin {}\n');
    const hookTag = opts.withCordovaHook ? '<hook type="after_prepare" src="scripts/hook.js" />' : '';
    writeFile(
      path.join(cDir, 'plugin.xml'),
      `<?xml version="1.0" encoding="UTF-8"?>
<plugin id="cordova-plugin-sample" version="1.2.3">
  <name>Sample</name>
  ${hookTag}
  <js-module src="www/sample.js" name="sample">
    <clobbers target="window.SampleCordova" />
  </js-module>
  <platform name="android">
    <config-file target="AndroidManifest.xml" parent="/*">
      <uses-permission android:name="android.permission.VIBRATE" />
    </config-file>
    <config-file target="res/xml/config.xml" parent="/*">
      <feature name="Sample"><param name="android-package" value="org.example.sample.SamplePlugin" /></feature>
    </config-file>
    <source-file src="src/android/SamplePlugin.java" target-dir="src/org/example/sample" />
  </platform>
  <platform name="ios">
    <config-file target="config.xml" parent="/*">
      <feature name="Sample"><param name="ios-package" value="SamplePlugin" /></feature>
    </config-file>
    <source-file src="src/ios/SamplePlugin.swift" />
    <framework src="CoreMotion.framework" />
  </platform>
</plugin>
`
    );
  }

  writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'mock-cap-app', dependencies: deps }, null, 2));
  writeFile(
    path.join(dir, 'main.ts'),
    `import { Application } from '@webviewjs/webview';
const app = new Application();
const win = app.createBrowserWindow({ title: 'Cap App', width: 400, height: 700, logical: true });
win.registerProtocol('app', (req) => new Response('ok:' + req.url, { status: 200 }));
const view = win.createWebview({ html: '<h1>Hello Capacitor</h1>', enableDevtools: true });
view.expose('api', { ping: () => 'pong' });
app.run();
`
  );
}

// 1. CLI args, config options & static protocol extraction
step('1. CLI args, config options & static protocol extraction');
{
  const parsed = parseCliArgs(['--source', 'app.ts', '--emit-android', './out', '--capacitor']);
  assert.equal(parsed.error, '');
  assert.equal(parsed.capacitor, true);

  const schemes = extractStaticProtocolSchemes(
    `win.registerProtocol('app', fn); win.registerProtocol("assets", fn); win.registerProtocol('https', fn);`
  );
  assert.deepEqual(schemes, ['app', 'assets']);

  const cfgDir = path.join(TMP, 'cfg-check');
  writeFile(
    path.join(cfgDir, 'android.json'),
    JSON.stringify({ appId: 'com.test.cap', appName: 'Cap', capacitor: true, capacitorConfig: { server: { androidScheme: 'https' } } })
  );
  const aCfg = resolveAndroidConfig({
    appId: null,
    appName: null,
    icon: null,
    configPath: path.join(cfgDir, 'android.json'),
    target: 'android',
    sourcePath: null,
    outputPath: null
  });
  assert.equal(aCfg.error, '');
  assert.equal(aCfg.config.capacitor, true);
  assert.equal(aCfg.config.capacitorConfig.server.androidScheme, 'https');

  writeFile(
    path.join(cfgDir, 'ios.json'),
    JSON.stringify({ bundleId: 'com.test.cap', appName: 'Cap', capacitor: false, iosDependencyManager: 'cocoapods', protocols: ['Custom'] })
  );
  const iCfg = resolveIosConfig({
    bundleId: null,
    appName: null,
    icon: null,
    configPath: path.join(cfgDir, 'ios.json'),
    target: 'ios',
    sourcePath: null,
    outputPath: null
  });
  assert.equal(iCfg.error, '');
  assert.equal(iCfg.config.capacitor, false);
  assert.equal(iCfg.config.iosDependencyManager, 'cocoapods');
  assert.deepEqual(iCfg.config.protocols, ['custom']);
  console.log('PASS: CLI args, config parsing & static protocol extraction');
}

// 2. Plugin discovery (Capacitor + Cordova + hook warning)
step('2. Plugin discovery (Capacitor + Cordova + hook warning)');
{
  const projDir = path.join(TMP, 'discover-proj');
  createMockProject(projDir, { withCapPlugin: true, withCordovaPlugin: true, withCordovaHook: true });

  const disc = discoverCapacitorPlugins(projDir);
  assert.ok(disc.capacitorAndroidDir && disc.capacitorAndroidDir.endsWith(path.join('@capacitor', 'android', 'capacitor')));
  assert.ok(disc.capacitorIosDir && disc.capacitorIosDir.endsWith(path.join('@capacitor', 'ios')));
  assert.equal(disc.capacitorPlugins.length, 1);
  assert.equal(disc.capacitorPlugins[0].name, '@capacitor/device');
  assert.equal(disc.capacitorPlugins[0].id, 'capacitor-device');
  assert.deepEqual(disc.capacitorPlugins[0].android.classpaths, ['com.capacitorjs.plugins.device.DevicePlugin']);
  assert.equal(disc.capacitorPlugins[0].ios.spmProductName, 'CapacitorDevice');
  assert.deepEqual(disc.capacitorPlugins[0].ios.classList, ['DevicePlugin']);

  assert.equal(disc.cordovaPlugins.length, 1);
  assert.equal(disc.cordovaPlugins[0].id, 'cordova-plugin-sample');
  assert.equal(disc.cordovaPlugins[0].hasHooks, true);
  assert.equal(disc.warnings.length, 1);
  assert.match(disc.warnings[0], /defines <hook> scripts/);
  console.log('PASS: Plugin discovery & Cordova hook warning');
}

// 3. Opt-in isolation: no plugins => lean shell
step('3. Opt-in isolation (no plugins keeps lean shell)');
{
  const leanDir = path.join(TMP, 'lean-proj');
  createMockProject(leanDir, { withCapRuntime: false, withCapPlugin: false, withCordovaPlugin: false });
  const androidOut = path.join(TMP, 'lean-android-out');
  const iosOut = path.join(TMP, 'lean-ios-out');

  execFileSync(
    process.execPath,
    [CLI, '--source', path.join(leanDir, 'main.ts'), '--emit-android', androidOut, '--no-typecheck'],
    { cwd: leanDir, stdio: 'inherit' }
  );
  const props = fs.readFileSync(path.join(androidOut, 'gradle.properties'), 'utf-8');
  assert.match(props, /android\.useAndroidX=false/);
  assert.ok(!fs.existsSync(path.join(androidOut, 'capacitor.settings.gradle')));

  execFileSync(
    process.execPath,
    [CLI, '--source', path.join(leanDir, 'main.ts'), '--emit-ios', iosOut, '--no-typecheck'],
    { cwd: leanDir, stdio: 'inherit' }
  );
  const vc = fs.readFileSync(path.join(iosOut, 'Sources/ViewController.swift'), 'utf-8');
  assert.match(vc, /class ViewController: UIViewController/);
  assert.ok(!fs.existsSync(path.join(iosOut, 'CapApp-SPM/Package.swift')));
  assert.ok(!fs.existsSync(path.join(iosOut, 'Podfile')));
  console.log('PASS: Apps with no plugins keep the lean shell');
}

// 4. Android Capacitor + Cordova host emission
step('4. Android Capacitor + Cordova project emission');
{
  const projDir = path.join(TMP, 'cap-android-proj');
  createMockProject(projDir, { withCapPlugin: true, withCordovaPlugin: true });
  const outDir = path.join(TMP, 'cap-android-out');

  execFileSync(
    process.execPath,
    [CLI, '--source', path.join(projDir, 'main.ts'), '--emit-android', outDir, '--android-id', 'com.acme.capapp', '--no-typecheck'],
    { cwd: projDir, stdio: 'inherit' }
  );

  const expected = [
    'variables.gradle',
    'settings.gradle',
    'capacitor.settings.gradle',
    'build.gradle',
    'gradle.properties',
    'app/build.gradle',
    'app/capacitor.build.gradle',
    'app/src/main/AndroidManifest.xml',
    'app/src/main/res/values/styles.xml',
    'app/src/main/res/xml/file_paths.xml',
    'app/src/main/assets/capacitor.config.json',
    'app/src/main/assets/capacitor.plugins.json',
    'app/src/main/assets/public/index.html',
    'app/src/main/assets/public/cordova.js',
    'app/src/main/assets/public/cordova_plugins.js',
    'app/src/main/assets/public/plugins/cordova-plugin-sample/www/sample.js',
    'app/src/main/java/com/acme/capapp/MainActivity.java',
    'app/src/main/jniLibs/arm64-v8a/libtnapp.so',
    'capacitor-cordova-android-plugins/build.gradle',
    'capacitor-cordova-android-plugins/src/main/java/org/example/sample/SamplePlugin.java',
    'capacitor-cordova-android-plugins/src/main/res/xml/config.xml'
  ];
  for (const rel of expected) {
    assert.ok(fs.existsSync(path.join(outDir, rel)), `Missing ${rel}`);
  }

  const props = fs.readFileSync(path.join(outDir, 'gradle.properties'), 'utf-8');
  assert.match(props, /android\.useAndroidX=true/);
  assert.match(props, /android\.enableJetifier=true/);

  const capPlugins = JSON.parse(fs.readFileSync(path.join(outDir, 'app/src/main/assets/capacitor.plugins.json'), 'utf-8'));
  assert.deepEqual(capPlugins, [{ pkg: '@capacitor/device', classpath: 'com.capacitorjs.plugins.device.DevicePlugin' }]);

  const settings = fs.readFileSync(path.join(outDir, 'settings.gradle'), 'utf-8');
  assert.match(settings, /include ':capacitor-android'/);
  assert.match(settings, /include ':capacitor-cordova-android-plugins'/);
  assert.match(settings, /apply from: 'capacitor\.settings\.gradle'/);

  const capSettings = fs.readFileSync(path.join(outDir, 'capacitor.settings.gradle'), 'utf-8');
  assert.match(capSettings, /include ':capacitor-device'/);

  const manifest = fs.readFileSync(path.join(outDir, 'app/src/main/AndroidManifest.xml'), 'utf-8');
  assert.match(manifest, /android\.permission\.VIBRATE/);
  assert.match(manifest, /androidx\.core\.content\.FileProvider/);

  const mainAct = fs.readFileSync(path.join(outDir, 'app/src/main/java/com/acme/capapp/MainActivity.java'), 'utf-8');
  assert.match(mainAct, /public class MainActivity extends BridgeActivity/);
  assert.match(mainAct, /new BridgeWebViewClient\(this\.bridge\)/);
  assert.match(mainAct, /setServerBasePath/);
  assert.match(mainAct, /matchCustomProtocol/);
  console.log('PASS: Android Capacitor + Cordova host emitted cleanly');
}

// 5. iOS Capacitor host emission (SPM default + CocoaPods fallback with Cordova)
step('5. iOS Capacitor host emission (SPM & CocoaPods fallback)');
{
  // 5a: SPM-only Capacitor plugin -> CapApp-SPM/Package.swift
  const spmProj = path.join(TMP, 'cap-ios-spm-proj');
  createMockProject(spmProj, { withCapPlugin: true, withCordovaPlugin: false });
  const spmOut = path.join(TMP, 'cap-ios-spm-out');

  execFileSync(
    process.execPath,
    [CLI, '--source', path.join(spmProj, 'main.ts'), '--emit-ios', spmOut, '--ios-id', 'com.acme.capspm', '--ios-name', 'CapSpm', '--no-typecheck'],
    { cwd: spmProj, stdio: 'inherit' }
  );

  assert.ok(fs.existsSync(path.join(spmOut, 'CapApp-SPM/Package.swift')));
  assert.ok(!fs.existsSync(path.join(spmOut, 'Podfile')));
  const pkgSwift = fs.readFileSync(path.join(spmOut, 'CapApp-SPM/Package.swift'), 'utf-8');
  assert.match(pkgSwift, /capacitor-swift-pm/);
  assert.match(pkgSwift, /CapacitorDevice/);

  const pbx = fs.readFileSync(path.join(spmOut, 'CapSpm.xcodeproj/project.pbxproj'), 'utf-8');
  assert.match(pbx, /XCLocalSwiftPackageReference/);
  assert.match(pbx, /capacitor\.config\.json in Resources/);

  const capCfg = JSON.parse(fs.readFileSync(path.join(spmOut, 'capacitor.config.json'), 'utf-8'));
  assert.deepEqual(capCfg.packageClassList, ['DevicePlugin']);

  const vc = fs.readFileSync(path.join(spmOut, 'Sources/ViewController.swift'), 'utf-8');
  assert.match(vc, /class ViewController: CAPBridgeViewController/);
  assert.match(vc, /preRegisteredSchemes: \[String\] = \["app"\]/);
  assert.match(vc, /override func webViewConfiguration/);
  assert.match(vc, /override func capacitorDidLoad/);
  assert.match(vc, /setServerBasePath/);
  assert.ok(!vc.includes('.removeAllUserScripts('), 'Must not wipe Capacitor WKUserScripts');

  // 5b: With Cordova plugin -> Podfile + capacitor-cordova-ios-plugins
  const podProj = path.join(TMP, 'cap-ios-pod-proj');
  createMockProject(podProj, { withCapPlugin: true, withCordovaPlugin: true });
  const podOut = path.join(TMP, 'cap-ios-pod-out');

  execFileSync(
    process.execPath,
    [CLI, '--source', path.join(podProj, 'main.ts'), '--emit-ios', podOut, '--ios-id', 'com.acme.cappod', '--ios-name', 'CapPod', '--no-typecheck'],
    { cwd: podProj, stdio: 'inherit' }
  );
  assert.ok(fs.existsSync(path.join(podOut, 'Podfile')));
  assert.ok(!fs.existsSync(path.join(podOut, 'CapApp-SPM/Package.swift')));
  assert.ok(fs.existsSync(path.join(podOut, 'capacitor-cordova-ios-plugins/CordovaPlugins.podspec')));
  assert.ok(fs.existsSync(path.join(podOut, 'public/cordova_plugins.js')));
  const podfile = fs.readFileSync(path.join(podOut, 'Podfile'), 'utf-8');
  assert.match(podfile, /pod 'Capacitor'/);
  assert.match(podfile, /pod 'CapacitorDevice'/);
  assert.match(podfile, /pod 'CordovaPlugins'/);
  console.log('PASS: iOS Capacitor SPM & CocoaPods host emitted cleanly');
}

// 6. Missing @capacitor/android or @capacitor/ios diagnostic
step('6. Clear diagnostic when @capacitor/android or @capacitor/ios is missing');
{
  const missingDir = path.join(TMP, 'missing-runtime-proj');
  createMockProject(missingDir, { withCapRuntime: false, withCapPlugin: false });

  let androidErr = '';
  try {
    execFileSync(
      process.execPath,
      [CLI, '--source', path.join(missingDir, 'main.ts'), '--emit-android', path.join(TMP, 'fail-android'), '--capacitor', '--no-typecheck'],
      { cwd: missingDir, stdio: ['ignore', 'pipe', 'pipe'] }
    );
  } catch (err) {
    androidErr = String(err.stderr ?? '');
  }
  assert.match(androidErr, /npm install @capacitor\/core @capacitor\/android/);

  let iosErr = '';
  try {
    execFileSync(
      process.execPath,
      [CLI, '--source', path.join(missingDir, 'main.ts'), '--emit-ios', path.join(TMP, 'fail-ios'), '--capacitor', '--no-typecheck'],
      { cwd: missingDir, stdio: ['ignore', 'pipe', 'pipe'] }
    );
  } catch (err) {
    iosErr = String(err.stderr ?? '');
  }
  assert.match(iosErr, /npm install @capacitor\/core @capacitor\/ios/);
  console.log('PASS: Clear install diagnostics for missing Capacitor runtime packages');
}

console.log('\nAll Capacitor host tests passed!');
