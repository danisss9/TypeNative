// End-to-end test suite for third-party Go library support (`typenative --install-lib`).
// Tests pure-Go library installation, automatic .d.ts generation, type-checking,
// runtime execution, subpackage expansion, transitive API types, coexistence with
// govendor/ (node:*), multi-file import pruning, --emit-go, sync/restore, and
// error diagnostics.
//
// Usage: node scripts/test-go-libs.mjs [--native]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const useNative = process.argv.includes('--native');
const exe = process.platform === 'win32' ? '.exe' : '';
const nativeBin = path.join(root, 'native', `typenative${exe}`);
const nodeCli = path.join(root, 'bin', 'cli.js');

function runTn(args, cwd) {
  const cmd = useNative ? nativeBin : 'node';
  const fullArgs = useNative ? args : [nodeCli, ...args];
  const res = spawnSync(cmd, fullArgs, { cwd, encoding: 'utf-8' });
  return {
    status: res.status ?? 1,
    stdout: (res.stdout ?? '').replace(/\r\n/g, '\n'),
    stderr: (res.stderr ?? '').replace(/\r\n/g, '\n')
  };
}

function assert(cond, msg) {
  if (!cond) {
    console.error(`✘ FAIL: ${msg}`);
    process.exit(1);
  }
}

function test(name, fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tn-golib-'));
  try {
    fn(dir);
    console.log(`✔ ${name}`);
  } catch (err) {
    console.error(`✘ ${name}: ${err.message}`);
    process.exit(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`Running Go library tests (${useNative ? 'native/typenative' : 'node bin/cli.js'})...`);

// 1. Basic pure-Go library (github.com/google/uuid): install, .d.ts, run, GoError, sync/restore, --emit-go
test('github.com/google/uuid: install, type-check, execute, GoError, sync, --emit-go', (dir) => {
  const install = runTn(['--install-lib', 'github.com/google/uuid'], dir);
  assert(install.status === 0, `install failed:\n${install.stdout}\n${install.stderr}`);

  const dtsPath = path.join(dir, 'types', 'go', 'github.com', 'google', 'uuid.d.ts');
  const metaPath = path.join(dir, '.typenative', 'go', 'metadata.json');
  const manifestPath = path.join(dir, '.typenative', 'go', 'libs.json');
  const goModPath = path.join(dir, '.typenative', 'go', 'go.mod');
  const goSumPath = path.join(dir, '.typenative', 'go', 'go.sum');

  assert(existsSync(dtsPath), 'missing types/go/github.com/google/uuid.d.ts');
  assert(existsSync(metaPath), 'missing .typenative/go/metadata.json');
  assert(existsSync(manifestPath), 'missing .typenative/go/libs.json');
  assert(existsSync(goModPath), 'missing .typenative/go/go.mod');
  assert(existsSync(goSumPath), 'missing .typenative/go/go.sum');

  const dts = readFileSync(dtsPath, 'utf-8');
  assert(dts.includes("declare module 'go:github.com/google/uuid'"), 'd.ts missing module declaration');
  assert(dts.includes('export function NewString(): string;'), 'd.ts missing NewString');

  const mainTs = path.join(dir, 'main.ts');
  writeFileSync(
    mainTs,
    `import * as uuid from 'go:github.com/google/uuid';
import { Parse } from 'go:github.com/google/uuid';

const s = uuid.NewString();
if (s.length !== 36) throw new Error('bad uuid length: ' + s);
const parsed = Parse(s);
if (parsed.String() !== s) throw new Error('roundtrip mismatch');

let threw = false;
try {
  Parse('not-a-valid-uuid');
} catch (e) {
  threw = (e as Error).message.length > 0;
}
if (!threw) throw new Error('expected Parse to throw GoError');
if (parsed.Version() !== 4) throw new Error('expected version 4, got ' + parsed.Version());
console.log('UUID_OK:' + uuid.Version(parsed.Version()).String());
`
  );

  const runRes = runTn([mainTs, '--script'], dir);
  assert(runRes.status === 0, `run failed:\n${runRes.stdout}\n${runRes.stderr}`);
  assert(runRes.stdout.includes('UUID_OK:VERSION_4'), `unexpected output: ${runRes.stdout}`);

  // Test --emit-go builds directly with `go build -C <out>`
  const emitDir = path.join(dir, 'emitted-go');
  const emitRes = runTn(['--source', mainTs, '--emit-go', emitDir], dir);
  assert(emitRes.status === 0, `--emit-go failed:\n${emitRes.stdout}\n${emitRes.stderr}`);
  assert(existsSync(path.join(emitDir, 'go.mod')), 'emitted go.mod missing');
  assert(existsSync(path.join(emitDir, 'go.sum')), 'emitted go.sum missing');
  const goBuild = spawnSync('go', ['-C', emitDir, 'build', '-o', `app${exe}`, '.'], { encoding: 'utf-8' });
  assert(goBuild.status === 0, `go build -C emitted-go failed:\n${goBuild.stderr}`);

  // Test sync/restore mode: delete types/go/ and metadata.json, run bare --install-lib
  rmSync(path.join(dir, 'types'), { recursive: true, force: true });
  rmSync(metaPath, { force: true });
  const syncRes = runTn(['--install-lib'], dir);
  assert(syncRes.status === 0, `bare --install-lib sync failed:\n${syncRes.stdout}\n${syncRes.stderr}`);
  assert(existsSync(dtsPath), 'sync did not regenerate uuid.d.ts');
  assert(existsSync(metaPath), 'sync did not regenerate metadata.json');
  assert(readFileSync(dtsPath, 'utf-8') === dts, 'regenerated d.ts differs from original');
});

// 2. Package name != last path segment (gopkg.in/yaml.v3) + struct new + named import
test('gopkg.in/yaml.v3: dotted path, package name != segment, new Node(), Unmarshal', (dir) => {
  const install = runTn(['--install-lib', 'gopkg.in/yaml.v3@v3.0.1'], dir);
  assert(install.status === 0, `install failed:\n${install.stdout}\n${install.stderr}`);

  const dtsPath = path.join(dir, 'types', 'go', 'gopkg.in', 'yaml.v3.d.ts');
  assert(existsSync(dtsPath), 'missing types/go/gopkg.in/yaml.v3.d.ts');

  const mainTs = path.join(dir, 'main.ts');
  writeFileSync(
    mainTs,
    `import * as yaml from 'go:gopkg.in/yaml.v3';
import { Node } from 'go:gopkg.in/yaml.v3';

const doc = new Node();
const input = new TextEncoder().encode('greeting: hello\\ncount: 42\\n');
yaml.Unmarshal(input, doc);
const out = yaml.Marshal(doc);
const text = new TextDecoder().decode(out).trim();
console.log(text);
`
  );

  const runRes = runTn([mainTs, '--script'], dir);
  assert(runRes.status === 0, `run failed:\n${runRes.stdout}\n${runRes.stderr}`);
  assert(runRes.stdout.includes('greeting: hello') && runRes.stdout.includes('count: 42'), `unexpected yaml output: ${runRes.stdout}`);
});

// 3. Subpackage auto-expansion (golang.org/x/sync) + multi-file import pruning
test('golang.org/x/sync: module root auto-expansion + multi-file import pruning', (dir) => {
  const install = runTn(['--install-lib', 'golang.org/x/sync'], dir);
  assert(install.status === 0, `install failed:\n${install.stdout}\n${install.stderr}`);

  const errgroupDts = path.join(dir, 'types', 'go', 'golang.org', 'x', 'sync', 'errgroup.d.ts');
  const singleflightDts = path.join(dir, 'types', 'go', 'golang.org', 'x', 'sync', 'singleflight.d.ts');
  assert(existsSync(errgroupDts), 'auto-expansion missed errgroup.d.ts');
  assert(existsSync(singleflightDts), 'auto-expansion missed singleflight.d.ts');

  // Helper file does NOT import Go lib (verifies multi-file import pruning!)
  writeFileSync(
    path.join(dir, 'helper.ts'),
    `export function tag(s: string): string { return '[' + s + ']'; }\n`
  );
  const mainTs = path.join(dir, 'main.ts');
  writeFileSync(
    mainTs,
    `import * as errgroup from 'go:golang.org/x/sync/errgroup';
import { tag } from './helper.ts';

const g = new errgroup.Group();
let ran = false;
g.Go(() => {
  ran = true;
  return null;
});
g.Wait();
console.log(tag(ran ? 'SYNC_OK' : 'SYNC_BAD'));
`
  );

  const runRes = runTn([mainTs, '--script'], dir);
  assert(runRes.status === 0, `run failed:\n${runRes.stdout}\n${runRes.stderr}`);
  assert(runRes.stdout.includes('[SYNC_OK]'), `unexpected output: ${runRes.stdout}`);
});

// 4. Transitive API dependency types (github.com/spf13/cobra -> github.com/spf13/pflag)
test('github.com/spf13/cobra: transitive API package (pflag) auto-generated and callable', (dir) => {
  const install = runTn(['--install-lib', 'github.com/spf13/cobra'], dir);
  assert(install.status === 0, `install failed:\n${install.stdout}\n${install.stderr}`);

  const cobraDts = path.join(dir, 'types', 'go', 'github.com', 'spf13', 'cobra.d.ts');
  const pflagDts = path.join(dir, 'types', 'go', 'github.com', 'spf13', 'pflag.d.ts');
  assert(existsSync(cobraDts), 'missing cobra.d.ts');
  assert(existsSync(pflagDts), 'missing transitive pflag.d.ts');

  const mainTs = path.join(dir, 'main.ts');
  writeFileSync(
    mainTs,
    `import * as cobra from 'go:github.com/spf13/cobra';

const cmd = new cobra.Command({ Use: 'demo', Short: 'demo command' });
cmd.Flags().String('name', 'world', 'name to greet');
const flag = cmd.Flags().Lookup('name');
console.log('COBRA_OK:' + cmd.Use + ':' + flag.DefValue);
`
  );

  const runRes = runTn([mainTs, '--script'], dir);
  assert(runRes.status === 0, `run failed:\n${runRes.stdout}\n${runRes.stderr}`);
  assert(runRes.stdout.includes('COBRA_OK:demo:world'), `unexpected output: ${runRes.stdout}`);
});

// 5. Coexistence with govendor/ (node:zlib Brotli + user Go lib)
test('coexistence: node:zlib (govendor) + user Go library in same program', (dir) => {
  const install = runTn(['--install-lib', 'github.com/google/uuid'], dir);
  assert(install.status === 0, `install failed:\n${install.stdout}\n${install.stderr}`);

  const mainTs = path.join(dir, 'main.ts');
  writeFileSync(
    mainTs,
    `import zlib from 'node:zlib';
import { NewString } from 'go:github.com/google/uuid';

const id = NewString();
const compressed = zlib.brotliCompressSync(Buffer.from(id));
const restored = zlib.brotliDecompressSync(compressed).toString('utf8');
if (restored !== id) throw new Error('brotli roundtrip failed');
console.log('COEXIST_OK:' + restored.length);
`
  );

  const runRes = runTn([mainTs, '--script'], dir);
  assert(runRes.status === 0, `run failed:\n${runRes.stdout}\n${runRes.stderr}`);
  assert(runRes.stdout.includes('COEXIST_OK:36'), `unexpected output: ${runRes.stdout}`);
});

// 6. Error diagnostic when importing an uninstalled third-party Go library
test('diagnostics: uninstalled go:* import suggests --install-lib', (dir) => {
  const mainTs = path.join(dir, 'main.ts');
  writeFileSync(
    mainTs,
    `import * as missing from 'go:github.com/example/notinstalled';
console.log(missing);
`
  );
  // With typecheck (TS2307 hint)
  const tcRes = runTn(['--source', mainTs, '--emit-go', path.join(dir, 'out1')], dir);
  assert(tcRes.status !== 0, 'expected non-zero exit with typecheck');
  assert(
    (tcRes.stdout + tcRes.stderr).includes('--install-lib'),
    `expected --install-lib hint in typecheck output:\n${tcRes.stdout}\n${tcRes.stderr}`
  );

  // Without typecheck (transpiler diagnostic)
  const noTcRes = runTn(['--no-typecheck', '--source', mainTs, '--emit-go', path.join(dir, 'out2')], dir);
  assert(noTcRes.status !== 0, 'expected non-zero exit without typecheck');
  assert(
    (noTcRes.stdout + noTcRes.stderr).includes('typenative --install-lib github.com/example/notinstalled'),
    `expected --install-lib diagnostic:\n${noTcRes.stdout}\n${noTcRes.stderr}`
  );
});

// 7. Error diagnostic when installing a cgo-only Go package (local synthetic cgo module)
test('diagnostics: cgo-only package is rejected cleanly', (dir) => {
  const wsDir = path.join(dir, '.typenative', 'go');
  const cgoPkgDir = path.join(dir, 'fake-cgo-pkg');
  mkdirSync(wsDir, { recursive: true });
  mkdirSync(cgoPkgDir, { recursive: true });
  writeFileSync(path.join(cgoPkgDir, 'go.mod'), 'module example.com/fakecgo\n\ngo 1.26\n');
  writeFileSync(
    path.join(cgoPkgDir, 'cgo.go'),
    `package fakecgo\n/*\nint add(int a, int b) { return a + b; }\n*/\nimport "C"\nfunc Add(a, b int) int { return int(C.add(C.int(a), C.int(b))) }\n`
  );
  writeFileSync(
    path.join(wsDir, 'go.mod'),
    `module tnlibs\n\ngo 1.26\n\nrequire example.com/fakecgo v0.0.0\n\nreplace example.com/fakecgo => ${cgoPkgDir.split('\\').join('/')}\n`
  );

  // Run golibgen directly on the cgo package via --install-lib with replace already in go.mod
  const res = runTn(['--install-lib', 'example.com/fakecgo'], dir);
  assert(res.status !== 0, 'expected cgo package install to fail');
  const combined = (res.stdout + res.stderr).toLowerCase();
  assert(combined.includes('cgo'), `expected cgo error message, got:\n${res.stdout}\n${res.stderr}`);
});

console.log('All Go library tests passed!');
