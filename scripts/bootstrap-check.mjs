// Bootstrap fixpoint & type-check parity:
//   Stage 1 (Node CLI) and Stage 2 (self-hosted native/typenative) must emit
//   byte-identical Go for src/native/main.ts, and native/typenative must match
//   Node CLI type-checking on both default TypeNative (`lib: []` + `types/`)
//   and standard-lib (`native/lib/`) TypeScript projects.
// Usage: node scripts/bootstrap-check.mjs
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const exe = process.platform === 'win32' ? '.exe' : '';
const nativeBin = path.join(root, 'native', `typenative${exe}`);
const emitDir = path.join(root, 'dist', 'bootstrap-go');

// Transpiles src/native/main.ts into emitDir, returning every generated Go file
function stage(command, args) {
  rmSync(emitDir, { recursive: true, force: true });
  const result = spawnSync(command, [...args, '--source', 'src/native/main.ts', '--emit-go', emitDir], {
    cwd: root,
    encoding: 'utf-8'
  });
  if (result.status !== 0) {
    console.error(`${command} failed:\n${result.stdout}${result.stderr}`);
    process.exit(1);
  }
  const files = new Map();
  for (const name of readdirSync(emitDir).filter((f) => f.endsWith('.go')).sort()) {
    files.set(name, readFileSync(path.join(emitDir, name), 'utf-8'));
  }
  return files;
}

const stage1 = stage('node', [path.join(root, 'bin', 'cli.js')]);
const stage2 = stage(nativeBin, []);
rmSync(emitDir, { recursive: true, force: true });

let differences = 0;
for (const name of new Set([...stage1.keys(), ...stage2.keys()])) {
  const a = stage1.get(name);
  const b = stage2.get(name);
  if (a === b) continue;
  differences++;
  if (a === undefined || b === undefined) {
    console.error(`✘ ${name}: only produced by stage ${a === undefined ? 2 : 1}`);
    continue;
  }
  const linesA = a.split('\n');
  const linesB = b.split('\n');
  const line = linesA.findIndex((l, i) => l !== linesB[i]);
  console.error(`✘ ${name}:${line + 1} differs\n  node:   ${linesA[line]?.slice(0, 160)}\n  native: ${linesB[line]?.slice(0, 160)}`);
}
if (differences > 0) process.exit(1);
console.log(`Bootstrap fixpoint holds: ${stage1.size} Go files identical`);

// Stage 3: type-check parity between Node CLI and native/typenative on both
// TypeNative's default `lib: []` + `types/*.d.ts` and a standard-lib tsconfig
// resolved from `native/lib/`.
function runCheck(command, args, cwd, entry) {
  const outDir = path.join(cwd, 'emit-out');
  rmSync(outDir, { recursive: true, force: true });
  const res = spawnSync(command, [...args, '--source', entry, '--emit-go', outDir], {
    cwd,
    encoding: 'utf-8'
  });
  rmSync(outDir, { recursive: true, force: true });
  return {
    status: res.status ?? 1,
    output: `${res.stdout ?? ''}${res.stderr ?? ''}`.replace(/\r\n/g, '\n').trim()
  };
}

function assertTypeCheckParity(label, setupFn, expectErrorCode) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'tn-tc-parity-'));
  try {
    const entry = setupFn(tmp);
    const nodeRes = runCheck('node', [path.join(root, 'bin', 'cli.js')], tmp, entry);
    const nativeRes = runCheck(nativeBin, [], tmp, entry);
    if (expectErrorCode) {
      if (nodeRes.status === 0 || nativeRes.status === 0) {
        console.error(`✘ ${label}: expected non-zero exit (node=${nodeRes.status}, native=${nativeRes.status})`);
        process.exit(1);
      }
      if (!nodeRes.output.includes(expectErrorCode) || !nativeRes.output.includes(expectErrorCode)) {
        console.error(`✘ ${label}: expected ${expectErrorCode}\n  node:   ${nodeRes.output}\n  native: ${nativeRes.output}`);
        process.exit(1);
      }
      if (nodeRes.output !== nativeRes.output) {
        console.error(`✘ ${label}: diagnostic mismatch\n  node:   ${nodeRes.output}\n  native: ${nativeRes.output}`);
        process.exit(1);
      }
    } else {
      if (nodeRes.status !== 0 || nativeRes.status !== 0) {
        console.error(`✘ ${label}: expected exit 0\n  node (${nodeRes.status}):   ${nodeRes.output}\n  native (${nativeRes.status}): ${nativeRes.output}`);
        process.exit(1);
      }
    }
    console.log(`✔ type-check parity: ${label}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// 3a. Default lib:[] + types/*.d.ts (valid & invalid)
assertTypeCheckParity('default types/ (valid)', (dir) => {
  const file = path.join(dir, 'ok.ts');
  writeFileSync(file, 'const m = new Map<string, number>([["a", 1]]);\nconsole.log(m.get("a") ?? 0);\n');
  return file;
}, null);

assertTypeCheckParity('default types/ (invalid TS2322)', (dir) => {
  const file = path.join(dir, 'bad.ts');
  writeFileSync(file, 'const x: number = "not a number";\nconsole.log(x);\n');
  return file;
}, 'TS2322');

// 3b. Standard-lib tsconfig using native/lib/ (valid & invalid)
assertTypeCheckParity('standard-lib tsconfig (valid)', (dir) => {
  writeFileSync(
    path.join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        lib: ['ES2022'],
        strict: true,
        noEmit: true
      }
    })
  );
  const file = path.join(dir, 'std-ok.ts');
  writeFileSync(file, 'const xs: ReadonlyArray<number> = [1, 2, 3];\nconst p: Promise<number> = Promise.resolve(xs.at(-1) ?? 0);\nvoid p;\n');
  return file;
}, null);

assertTypeCheckParity('standard-lib tsconfig (invalid TS2322)', (dir) => {
  writeFileSync(
    path.join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        lib: ['ES2022'],
        strict: true,
        noEmit: true
      }
    })
  );
  const file = path.join(dir, 'std-bad.ts');
  writeFileSync(file, 'const p: Promise<number> = Promise.resolve("wrong");\nvoid p;\n');
  return file;
}, 'TS2322');
