// Builds the self-hosted native compiler into native/: a single standalone
// typenative binary (src/native/main.ts, which embeds the vendored TypeScript
// 6.0.3 compiler in-process) plus native/lib/lib.*.d.ts copied from
// node_modules/typescript/lib/ for standard-lib projects.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'native');
const libDir = path.join(outDir, 'lib');
const tsLibSrc = path.join(root, 'node_modules', 'typescript', 'lib');
const exe = process.platform === 'win32' ? '.exe' : '';

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

mkdirSync(outDir, { recursive: true });

// Compiling TypeNative + TypeScript 6.0.3 in a single Go package peaks above
// 16 GB RAM with full cross-package inlining; default to `-gcflags=-l` (<2 GB
// RAM, ~40s build) unless the caller overrides GOFLAGS explicitly.
const env =
  process.env.GOFLAGS === undefined
    ? { ...process.env, GOFLAGS: '-gcflags=-l' }
    : process.env;

run('node', ['bin/cli.js', '--source', 'src/native/main.ts', '--output', path.join(outDir, `typenative${exe}`)], env);

// Populate native/lib/ with standard TypeScript lib.*.d.ts declarations
mkdirSync(libDir, { recursive: true });
let libCount = 0;
for (const name of readdirSync(tsLibSrc)) {
  if (name.startsWith('lib.') && name.endsWith('.d.ts')) {
    copyFileSync(path.join(tsLibSrc, name), path.join(libDir, name));
    libCount++;
  }
}

console.log(`Native compiler ready in ${outDir} (copied ${libCount} lib.*.d.ts files into ${libDir})`);
