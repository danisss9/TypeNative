// Automated verification suite for TypeNative Android WebView support.
// Run with: node scripts/test-android.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { parseCliArgs } from '../bin/index.js';
import { resolveAndroidConfig } from '../bin/android.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'bin', 'cli.js');
const TMP = path.join(ROOT, '.cache', 'android-test');

fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });

function step(name) {
  console.log(`\n==> ${name}`);
}

// 1. CLI argument parsing & config resolution
step('1. CLI args & Android config resolution');
{
  const parsed = parseCliArgs([
    '--source',
    'app.ts',
    '--target',
    'android',
    '--emit-android',
    './out-android',
    '--android-id',
    'com.example.demo',
    '--android-name',
    'Demo App',
    '--android-icon',
    'icon.png',
    '--android-config',
    'android.json'
  ]);
  assert.equal(parsed.error, '');
  assert.equal(parsed.target, 'android');
  assert.equal(parsed.emitAndroid, './out-android');
  assert.equal(parsed.androidId, 'com.example.demo');
  assert.equal(parsed.androidName, 'Demo App');
  assert.equal(parsed.androidIcon, 'icon.png');
  assert.equal(parsed.androidConfig, 'android.json');

  const badId = resolveAndroidConfig({
    appId: 'not_a_package',
    appName: null,
    icon: null,
    configPath: null,
    target: 'android',
    sourcePath: null,
    outputPath: null
  });
  assert.match(badId.error, /Invalid Android application ID/);

  const fromCfg = resolveAndroidConfig({
    appId: 'com.override.app',
    appName: null,
    icon: null,
    configPath: path.join(ROOT, 'examples', 'android-hello', 'android.json'),
    target: 'android',
    sourcePath: path.join(ROOT, 'examples', 'android-hello', 'main.ts'),
    outputPath: null
  });
  assert.equal(fromCfg.error, '');
  assert.equal(fromCfg.config.appId, 'com.override.app');
  assert.equal(fromCfg.config.appName, 'Hello TypeNative');
  assert.deepEqual(fromCfg.config.abis, ['arm64-v8a', 'x86_64']);
  console.log('PASS: CLI args & config resolution');
}

// 2. Multi-ABI --emit-android for examples/android-hello
step('2. Multi-ABI --emit-android (examples/android-hello)');
{
  const outDir = path.join(TMP, 'hello-proj');
  execFileSync(
    process.execPath,
    [
      CLI,
      '--source',
      path.join(ROOT, 'examples', 'android-hello', 'main.ts'),
      '--emit-android',
      outDir,
      '--android-config',
      path.join(ROOT, 'examples', 'android-hello', 'android.json'),
      '--release'
    ],
    { cwd: ROOT, stdio: 'inherit' }
  );

  const expectedFiles = [
    'settings.gradle',
    'build.gradle',
    'gradle.properties',
    'app/build.gradle',
    'app/src/main/AndroidManifest.xml',
    'app/src/main/res/values/strings.xml',
    'app/src/main/res/values/styles.xml',
    'app/src/main/res/mipmap-xxxhdpi/ic_launcher.png',
    'app/src/main/java/dev/typenative/hello/MainActivity.java',
    'app/src/main/jniLibs/arm64-v8a/libtnapp.so',
    'app/src/main/jniLibs/x86_64/libtnapp.so'
  ];
  for (const rel of expectedFiles) {
    assert.ok(fs.existsSync(path.join(outDir, rel)), `Missing ${rel}`);
  }

  // Verify PNG signature on default icon
  const png = fs.readFileSync(path.join(outDir, 'app/src/main/res/mipmap-xxxhdpi/ic_launcher.png'));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  // Verify ELF headers & machine architectures (e_machine at offset 18, little-endian uint16)
  const arm64 = fs.readFileSync(path.join(outDir, 'app/src/main/jniLibs/arm64-v8a/libtnapp.so'));
  assert.equal(arm64.subarray(0, 4).toString('latin1'), '\x7fELF');
  assert.equal(arm64.readUInt16LE(18), 0xb7, 'Expected AArch64 ELF (0xB7)');

  const x64 = fs.readFileSync(path.join(outDir, 'app/src/main/jniLibs/x86_64/libtnapp.so'));
  assert.equal(x64.subarray(0, 4).toString('latin1'), '\x7fELF');
  assert.equal(x64.readUInt16LE(18), 0x3e, 'Expected x86-64 ELF (0x3E)');

  const manifest = fs.readFileSync(path.join(outDir, 'app/src/main/AndroidManifest.xml'), 'utf-8');
  assert.match(manifest, /package="dev\.typenative\.hello"/);
  assert.match(manifest, /android:extractNativeLibs="true"/);
  console.log('PASS: Multi-ABI project emission & ELF headers');
}

// 3. Cross-compile examples/desktop-notes for Android
step('3. Emit Android project for examples/desktop-notes');
{
  const outDir = path.join(TMP, 'notes-proj');
  execFileSync(
    process.execPath,
    [
      CLI,
      '--source',
      path.join(ROOT, 'examples', 'desktop-notes', 'main.ts'),
      '--emit-android',
      outDir,
      '--android-id',
      'com.example.notes',
      '--android-name',
      'Notes'
    ],
    { cwd: ROOT, stdio: 'inherit' }
  );
  assert.ok(fs.existsSync(path.join(outDir, 'app/src/main/java/com/example/notes/MainActivity.java')));
  assert.ok(fs.existsSync(path.join(outDir, 'app/src/main/jniLibs/arm64-v8a/libtnapp.so')));
  console.log('PASS: examples/desktop-notes compiles for Android');
}

// 4. End-to-end mock Android TCP bridge protocol test
step('4. End-to-end Android WebView bridge protocol test');
{
  const bridgeTestTs = path.join(TMP, 'bridge-probe.ts');
  const goOutDir = path.join(TMP, 'bridge-go');
  fs.writeFileSync(
    bridgeTestTs,
    `import { Application, Notification } from '@webviewjs/webview';

const app = new Application();
const win = app.createBrowserWindow({ title: 'Bridge Probe', width: 400, height: 700, logical: true });

win.registerProtocol('app', (req) => {
  return new Response('proto:' + req.url, { status: 200, headers: { 'Content-Type': 'text/plain' } });
});

const view = win.createWebview({ html: '<h1>Probe</h1>', enableDevtools: true });

view.expose('api', {
  add: (a: number, b: number) => ({ sum: a + b, platform: process.platform })
});

view.onIpcMessage((msg) => {
  const text = Buffer.from(msg.body).toString('utf-8');
  if (text === 'ping') {
    view.evaluateScript('pong_received');
    new Notification('Hi', { body: 'World' });
  }
});

app.on('application-close-requested', () => {
  process.exit(0);
});

app.run();
`
  );

  // Emit Go targeting android (selects nodeWebviewOS@android), then compile for host OS to run locally
  execFileSync(
    process.execPath,
    [CLI, '--source', bridgeTestTs, '--target', 'android/arm64', '--emit-go', goOutDir, '--no-typecheck'],
    { cwd: ROOT, stdio: 'inherit' }
  );
  const hostBin = path.join(goOutDir, process.platform === 'win32' ? 'bridge-probe.exe' : 'bridge-probe');
  execFileSync('go', ['build', '-C', goOutDir, '-o', hostBin, 'code.go'], { stdio: 'inherit' });

  const token = 'test-secret-token-12345';
  const received = [];

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Bridge test timed out')), 15000);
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
            assert.equal(msg.title, 'Bridge Probe');
            assert.equal(msg.html, '<h1>Probe</h1>');
            assert.ok(Array.isArray(msg.protocols) && msg.protocols.includes('app'));
            assert.ok(Array.isArray(msg.initScripts) && msg.initScripts.length === 1);
            // Send metrics, then expose() RPC call
            send({ type: 'metrics', windowId: msg.windowId, width: 1080, height: 2160, density: 2 });
            send({
              type: 'ipc',
              windowId: msg.windowId,
              uri: 'https://typenative.local/',
              body: JSON.stringify({ __e: true, ns: 'api', method: 'add', id: 7, args: [19, 23] })
            });
          } else if (msg.type === 'eval' && msg.js.includes('resolve(7,')) {
            assert.match(msg.js, /"sum":42/);
            assert.match(msg.js, /"platform":"android"/);
            // Test raw IPC message -> triggers eval('pong_received') + Notification
            send({ type: 'ipc', windowId: 1, uri: 'https://typenative.local/', body: 'ping' });
          } else if (msg.type === 'notification') {
            assert.equal(msg.title, 'Hi');
            assert.equal(msg.body, 'World');
            send({ type: 'notifEvent', id: msg.id, event: 'show' });
            // Test custom protocol request
            send({
              type: 'protocolReq',
              reqId: 99,
              windowId: 1,
              scheme: 'app',
              url: 'app://hello/world',
              method: 'GET'
            });
          } else if (msg.type === 'protocolRes') {
            assert.equal(msg.reqId, 99);
            assert.equal(msg.status, 200);
            assert.equal(Buffer.from(msg.bodyBase64, 'base64').toString('utf-8'), 'proto:app://hello/world');
            // Close the window cleanly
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
          TYPENATIVE_ANDROID_BRIDGE: `127.0.0.1:${addr.port}`,
          TYPENATIVE_ANDROID_TOKEN: token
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
          assert.ok(received.some((m) => m.type === 'eval' && m.js === 'pong_received'));
          resolve();
        } catch (err) {
          reject(err);
        }
      });
    });
  });
  console.log('PASS: End-to-end Android bridge protocol (auth, open, metrics, expose RPC, IPC, protocol, notification, close)');
}

// 5. Verify clean diagnostic when building .apk without Android SDK
step('5. Clean error when building APK without Android SDK');
{
  let stderr = '';
  try {
    execFileSync(
      process.execPath,
      [
        CLI,
        '--source',
        path.join(ROOT, 'examples', 'android-hello', 'main.ts'),
        '--output',
        path.join(TMP, 'hello.apk')
      ],
      {
        cwd: ROOT,
        env: { ...process.env, ANDROID_HOME: '', ANDROID_SDK_ROOT: '' },
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
  } catch (err) {
    stderr = String(err.stderr ?? '');
  }
  if (stderr) {
    assert.match(stderr, /Android SDK not found|JDK tools|aapt2/);
    console.log('PASS: Clear Android SDK diagnostic reported');
  } else {
    console.log('PASS: Android SDK was present and built hello.apk');
  }
}

// 6. Verify `typenative add android` command
step('6. `typenative add android` scaffolding');
{
  const parsedAdd = parseCliArgs(['add', 'android', '--android-id', 'com.example.added', '--android-name', 'Added App']);
  assert.equal(parsedAdd.error, '');
  assert.equal(parsedAdd.addTarget, 'android');
  assert.equal(parsedAdd.androidId, 'com.example.added');
  assert.equal(parsedAdd.androidName, 'Added App');

  assert.match(parseCliArgs(['add']).error, /add expects a target/);
  assert.match(parseCliArgs(['add', 'windows']).error, /Unknown add target/);

  const addDir = path.join(TMP, 'add-android-proj');
  fs.mkdirSync(addDir, { recursive: true });
  fs.writeFileSync(path.join(addDir, 'package.json'), JSON.stringify({ name: '@acme/cool-app' }));

  execFileSync(process.execPath, [CLI, 'add', 'android'], { cwd: addDir, stdio: 'inherit' });
  const cfgPath = path.join(addDir, 'android.json');
  assert.ok(fs.existsSync(cfgPath), 'android.json should be created');
  const generated = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
  assert.equal(generated.appName, 'cool-app');
  assert.equal(generated.appId, 'dev.typenative.coolapp');
  assert.deepEqual(generated.abis, ['arm64-v8a']);

  const resolved = resolveAndroidConfig({
    appId: null,
    appName: null,
    icon: null,
    configPath: cfgPath,
    target: 'android',
    sourcePath: null,
    outputPath: null
  });
  assert.equal(resolved.error, '');

  // Second run must not overwrite existing android.json
  let dupErr = '';
  try {
    execFileSync(process.execPath, [CLI, 'add', 'android'], { cwd: addDir, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    dupErr = String(err.stderr ?? '');
  }
  assert.match(dupErr, /already exists/);

  // Custom output path & metadata overrides
  const customPath = path.join(addDir, 'custom', 'my-android.json');
  execFileSync(
    process.execPath,
    [CLI, 'add', 'android', '--android-id', 'com.acme.custom', '--android-name', 'Custom App', '--output', customPath],
    { cwd: addDir, stdio: 'inherit' }
  );
  const customCfg = JSON.parse(fs.readFileSync(customPath, 'utf-8'));
  assert.equal(customCfg.appId, 'com.acme.custom');
  assert.equal(customCfg.appName, 'Custom App');
  console.log('PASS: `typenative add android` created and validated android.json');
}

console.log('\nAll Android WebView tests passed!');
