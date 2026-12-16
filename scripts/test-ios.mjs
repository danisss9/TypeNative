// Automated verification suite for TypeNative iOS WebView support.
// Run with: node scripts/test-ios.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { parseCliArgs } from '../bin/index.js';
import { resolveIosConfig } from '../bin/ios.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'bin', 'cli.js');
const TMP = path.join(ROOT, '.cache', 'ios-test');

fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });

function step(name) {
  console.log(`\n==> ${name}`);
}

// 1. CLI argument parsing & config resolution
step('1. CLI args & iOS config resolution');
{
  const parsed = parseCliArgs([
    '--source',
    'app.ts',
    '--target',
    'ios',
    '--emit-ios',
    './out-ios',
    '--ios-id',
    'com.example.demo',
    '--ios-name',
    'Demo App',
    '--ios-icon',
    'icon.png',
    '--ios-config',
    'ios.json'
  ]);
  assert.equal(parsed.error, '');
  assert.equal(parsed.target, 'ios');
  assert.equal(parsed.emitIos, './out-ios');
  assert.equal(parsed.iosId, 'com.example.demo');
  assert.equal(parsed.iosName, 'Demo App');
  assert.equal(parsed.iosIcon, 'icon.png');
  assert.equal(parsed.iosConfig, 'ios.json');

  const badId = resolveIosConfig({
    bundleId: 'not_a_bundle_id',
    appName: null,
    icon: null,
    configPath: null,
    target: 'ios',
    sourcePath: null,
    outputPath: null
  });
  assert.match(badId.error, /Invalid iOS bundle ID/);

  const simTarget = resolveIosConfig({
    bundleId: null,
    appName: 'SimApp',
    icon: null,
    configPath: null,
    target: 'ios/amd64',
    sourcePath: null,
    outputPath: null
  });
  assert.equal(simTarget.error, '');
  assert.equal(simTarget.config.sdk, 'iphonesimulator');
  assert.deepEqual(simTarget.config.archs, ['x86_64']);

  const fromCfg = resolveIosConfig({
    bundleId: 'com.override.iosapp',
    appName: null,
    icon: null,
    configPath: path.join(ROOT, 'examples', 'ios-hello', 'ios.json'),
    target: 'ios',
    sourcePath: path.join(ROOT, 'examples', 'ios-hello', 'main.ts'),
    outputPath: null
  });
  assert.equal(fromCfg.error, '');
  assert.equal(fromCfg.config.bundleId, 'com.override.iosapp');
  assert.equal(fromCfg.config.appName, 'Hello TypeNative');
  assert.equal(fromCfg.config.deploymentTarget, '15.0');
  assert.deepEqual(fromCfg.config.archs, ['arm64']);
  console.log('PASS: CLI args & config resolution');
}

// 2. --emit-ios for examples/ios-hello
step('2. --emit-ios Xcode project emission (examples/ios-hello)');
{
  const outDir = path.join(TMP, 'hello-proj');
  execFileSync(
    process.execPath,
    [
      CLI,
      '--source',
      path.join(ROOT, 'examples', 'ios-hello', 'main.ts'),
      '--emit-ios',
      outDir,
      '--ios-config',
      path.join(ROOT, 'examples', 'ios-hello', 'ios.json'),
      '--release'
    ],
    { cwd: ROOT, stdio: 'inherit' }
  );

  const expectedFiles = [
    'HelloTypeNative.xcodeproj/project.pbxproj',
    'HelloTypeNative.xcodeproj/xcshareddata/xcschemes/HelloTypeNative.xcscheme',
    'Info.plist',
    'Assets.xcassets/Contents.json',
    'Assets.xcassets/AppIcon.appiconset/Contents.json',
    'Assets.xcassets/AppIcon.appiconset/AppIcon.png',
    'Sources/TypeNativeBridge.h',
    'Sources/AppDelegate.swift',
    'Sources/ViewController.swift',
    'GoRuntime/code.go',
    'GoRuntime/go.mod',
    'GoRuntime/ios_entry.go',
    'GoRuntime/build-go.sh'
  ];
  for (const rel of expectedFiles) {
    assert.ok(fs.existsSync(path.join(outDir, rel)), `Missing ${rel}`);
  }

  // Verify PNG signature on default icon
  const png = fs.readFileSync(path.join(outDir, 'Assets.xcassets/AppIcon.appiconset/AppIcon.png'));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  // Verify Info.plist & project.pbxproj contents
  const plist = fs.readFileSync(path.join(outDir, 'Info.plist'), 'utf-8');
  assert.match(plist, /<string>dev\.typenative\.hello<\/string>/);
  assert.match(plist, /<string>Hello TypeNative<\/string>/);
  assert.match(plist, /NSAllowsLocalNetworking/);

  const pbx = fs.readFileSync(path.join(outDir, 'HelloTypeNative.xcodeproj/project.pbxproj'), 'utf-8');
  assert.match(pbx, /PRODUCT_BUNDLE_IDENTIFIER = "dev\.typenative\.hello"/);
  assert.match(pbx, /Build Go Runtime/);
  assert.match(pbx, /build-go\.sh/);
  assert.match(pbx, /"-ltnapp"/);
  assert.match(pbx, /"WebKit"/);

  // The safe-area inset must be cleared on the WebView's scroll view: WKWebView
  // itself has no contentInsetAdjustmentBehavior property, so using it there is
  // a Swift compile error that only a real Xcode build would catch.
  const viewController = fs.readFileSync(path.join(outDir, 'Sources/ViewController.swift'), 'utf-8');
  assert.match(viewController, /wv\.scrollView\.contentInsetAdjustmentBehavior = \.never/);
  assert.doesNotMatch(viewController, /wv\.contentInsetAdjustmentBehavior/);

  const iosEntry = fs.readFileSync(path.join(outDir, 'GoRuntime/ios_entry.go'), 'utf-8');
  assert.match(iosEntry, /\/\/go:build ios/);
  assert.match(iosEntry, /\/\/export TnIosStart/);

  const buildSh = fs.readFileSync(path.join(outDir, 'GoRuntime/build-go.sh'), 'utf-8');
  assert.match(buildSh, /-buildmode=c-archive/);
  assert.match(buildSh, /-trimpath -ldflags="-s -w"/);

  console.log('PASS: Xcode project emission & generated files');
}

// 3. Cross-emit examples/desktop-notes for iOS
step('3. Emit iOS project for examples/desktop-notes');
{
  const outDir = path.join(TMP, 'notes-proj');
  execFileSync(
    process.execPath,
    [
      CLI,
      '--source',
      path.join(ROOT, 'examples', 'desktop-notes', 'main.ts'),
      '--emit-ios',
      outDir,
      '--ios-id',
      'com.example.notes',
      '--ios-name',
      'Notes'
    ],
    { cwd: ROOT, stdio: 'inherit' }
  );
  assert.ok(fs.existsSync(path.join(outDir, 'Notes.xcodeproj/project.pbxproj')));
  assert.ok(fs.existsSync(path.join(outDir, 'GoRuntime/code.go')));
  assert.ok(fs.existsSync(path.join(outDir, 'GoRuntime/go.mod')));
  console.log('PASS: examples/desktop-notes emits cleanly for iOS');
}

// 4. End-to-end mock iOS TCP bridge protocol test
step('4. End-to-end iOS WebView bridge protocol test');
{
  const bridgeTestTs = path.join(TMP, 'bridge-probe.ts');
  const goOutDir = path.join(TMP, 'bridge-go');
  fs.writeFileSync(
    bridgeTestTs,
    `import { Application, Notification } from '@webviewjs/webview';

const app = new Application();
const win = app.createBrowserWindow({ title: 'iOS Bridge Probe', width: 390, height: 844, logical: true });

win.registerProtocol('app', (req) => {
  return new Response('ios-proto:' + req.url, { status: 200, headers: { 'Content-Type': 'text/plain' } });
});

const view = win.createWebview({ html: '<h1>iOS Probe</h1>', enableDevtools: true });

view.expose('api', {
  add: (a: number, b: number) => ({ sum: a + b, platform: process.platform })
});

view.onIpcMessage((msg) => {
  const text = Buffer.from(msg.body).toString('utf-8');
  if (text === 'ping') {
    view.evaluateScript('ios_pong_received');
    new Notification('Hi iOS', { body: 'World' });
  }
});

app.on('application-close-requested', () => {
  process.exit(0);
});

app.run();
`
  );

  // Emit Go targeting ios/arm64 (selects nodeWebviewOS@ios), then compile for host OS to run locally
  execFileSync(
    process.execPath,
    [CLI, '--source', bridgeTestTs, '--target', 'ios/arm64', '--emit-go', goOutDir, '--no-typecheck'],
    { cwd: ROOT, stdio: 'inherit' }
  );
  const hostBin = path.join(goOutDir, process.platform === 'win32' ? 'bridge-probe.exe' : 'bridge-probe');
  execFileSync('go', ['build', '-C', goOutDir, '-o', hostBin, 'code.go'], { stdio: 'inherit' });

  const token = 'ios-test-secret-token-67890';
  const received = [];

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('iOS bridge test timed out')), 15000);
    let clientSock = null;
    const send = (obj) => clientSock.write(JSON.stringify(obj) + '\n');

    const server = net.createServer((sock) => {
      clientSock = sock;
      sock.on('error', () => {});
      let buf = '';
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf-8');
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          received.push(msg);

          if (msg.type === 'open') {
            assert.equal(msg.title, 'iOS Bridge Probe');
            assert.equal(msg.html, '<h1>iOS Probe</h1>');
            assert.ok(Array.isArray(msg.protocols) && msg.protocols.includes('app'));
            assert.ok(Array.isArray(msg.initScripts) && msg.initScripts.length === 1);
            send({ type: 'metrics', windowId: msg.windowId, width: 1170, height: 2532, density: 3 });
            send({
              type: 'ipc',
              windowId: msg.windowId,
              uri: 'https://typenative.local/',
              body: JSON.stringify({ __e: true, ns: 'api', method: 'add', id: 7, args: [19, 23] })
            });
          } else if (msg.type === 'eval' && msg.js.includes('resolve(7,')) {
            assert.match(msg.js, /"sum":42/);
            assert.match(msg.js, /"platform":"ios"/);
            send({ type: 'ipc', windowId: 1, uri: 'https://typenative.local/', body: 'ping' });
          } else if (msg.type === 'notification') {
            assert.equal(msg.title, 'Hi iOS');
            assert.equal(msg.body, 'World');
            send({ type: 'notifEvent', id: msg.id, event: 'show' });
            send({
              type: 'protocolReq',
              reqId: 99,
              windowId: 1,
              scheme: 'app',
              url: 'app://hello/ios',
              method: 'GET'
            });
          } else if (msg.type === 'protocolRes') {
            assert.equal(msg.reqId, 99);
            assert.equal(msg.status, 200);
            assert.equal(Buffer.from(msg.bodyBase64, 'base64').toString('utf-8'), 'ios-proto:app://hello/ios');
            send({ type: 'closed', windowId: 1 });
          }
        }
      });
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const child = spawn(hostBin, [], {
        env: {
          ...process.env,
          TYPENATIVE_IOS_BRIDGE: `127.0.0.1:${addr.port}`,
          TYPENATIVE_IOS_TOKEN: token
        },
        stdio: 'inherit'
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        server.close();
        try {
          assert.equal(code, 0, `Expected exit code 0, got ${code}`);
          assert.equal(received[0]?.type, 'auth');
          assert.equal(received[0]?.token, token);
          assert.ok(received.some((m) => m.type === 'eval' && m.js === 'ios_pong_received'));
          resolve();
        } catch (err) {
          reject(err);
        }
      });
    });
  });
  console.log('PASS: End-to-end iOS bridge protocol (auth, open, metrics, expose RPC, IPC, protocol, notification, close)');
}

// 5. Verify .ipa build on macOS+Xcode, or clean diagnostic on non-macOS / without Xcode
step('5. Build hello.ipa (or clean diagnostic without macOS / Xcode)');
{
  const ipaPath = path.join(TMP, 'hello.ipa');
  let stderr = '';
  try {
    execFileSync(
      process.execPath,
      [
        CLI,
        '--source',
        path.join(ROOT, 'examples', 'ios-hello', 'main.ts'),
        '--output',
        ipaPath
      ],
      {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
  } catch (err) {
    stderr = String(err.stderr ?? err.stdout ?? '');
  }
  if (stderr) {
    assert.match(stderr, /iOS \.ipa\/\.app builds require macOS|Xcode command-line tools/);
    console.log('PASS: Clear iOS Xcode/macOS diagnostic reported');
  } else {
    assert.ok(fs.existsSync(ipaPath), 'Expected hello.ipa to be created');
    console.log('PASS: macOS + Xcode was present and built hello.ipa');
  }
}

// 6. Verify `typenative add ios` command
step('6. `typenative add ios` scaffolding');
{
  const parsedAdd = parseCliArgs(['add', 'ios', '--ios-id', 'com.example.added', '--ios-name', 'Added App']);
  assert.equal(parsedAdd.error, '');
  assert.equal(parsedAdd.addTarget, 'ios');
  assert.equal(parsedAdd.iosId, 'com.example.added');
  assert.equal(parsedAdd.iosName, 'Added App');

  assert.match(parseCliArgs(['add']).error, /add expects a target/);
  assert.match(parseCliArgs(['add', 'linux']).error, /Unknown add target/);

  const addDir = path.join(TMP, 'add-ios-proj');
  fs.mkdirSync(addDir, { recursive: true });
  fs.writeFileSync(path.join(addDir, 'package.json'), JSON.stringify({ name: '@acme/cool-app' }));

  execFileSync(process.execPath, [CLI, 'add', 'ios'], { cwd: addDir, stdio: 'inherit' });
  const cfgPath = path.join(addDir, 'ios.json');
  assert.ok(fs.existsSync(cfgPath), 'ios.json should be created');
  const generated = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
  assert.equal(generated.appName, 'cool-app');
  assert.equal(generated.bundleId, 'dev.typenative.cool-app');
  assert.deepEqual(generated.archs, ['arm64']);

  const resolved = resolveIosConfig({
    bundleId: null,
    appName: null,
    icon: null,
    configPath: cfgPath,
    target: 'ios',
    sourcePath: null,
    outputPath: null
  });
  assert.equal(resolved.error, '');

  // Second run must not overwrite existing ios.json
  let dupErr = '';
  try {
    execFileSync(process.execPath, [CLI, 'add', 'ios'], { cwd: addDir, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    dupErr = String(err.stderr ?? '');
  }
  assert.match(dupErr, /already exists/);

  // Custom output path & metadata overrides
  const customPath = path.join(addDir, 'custom', 'my-ios.json');
  execFileSync(
    process.execPath,
    [CLI, 'add', 'ios', '--ios-id', 'com.acme.custom', '--ios-name', 'Custom App', '--output', customPath],
    { cwd: addDir, stdio: 'inherit' }
  );
  const customCfg = JSON.parse(fs.readFileSync(customPath, 'utf-8'));
  assert.equal(customCfg.bundleId, 'com.acme.custom');
  assert.equal(customCfg.appName, 'Custom App');
  console.log('PASS: `typenative add ios` created and validated ios.json');
}

console.log('\nAll iOS WebView tests passed!');
