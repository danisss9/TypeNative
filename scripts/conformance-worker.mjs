// Persistent worker for conformance-parallel.mjs (Node mode).
// Keeps Node, the transpiler, TypeScript, and parsed .d.ts files warm across
// probes instead of paying cold-start + Go-check + .d.ts-parse on every probe.
import { spawn } from 'node:child_process';
import module from 'node:module';
import path from 'node:path';

module.enableCompileCache?.();

const ts = (await import('typescript')).default;
const { run, parseCliArgs } = await import('../bin/index.js');
const { createAstParser } = await import('../bin/parse-ast.js');
const { createTypeChecker } = await import('../bin/typecheck.js');
const checker = createTypeChecker(ts);
const parseAstJson = createAstParser(ts, checker.getCachedSourceFile);

const root = path.resolve(import.meta.dirname, '..');
const typesDir = path.join(root, 'types');
const vendorDir = path.join(root, 'govendor');
const exeName = process.platform === 'win32' ? 'native.exe' : 'native';

class ExitSignal extends Error {
  constructor(code) {
    super(`exit ${code}`);
    this.code = code;
  }
}

const origExit = process.exit.bind(process);
const origStdoutWrite = process.stdout.write.bind(process.stdout);
const origStderrWrite = process.stderr.write.bind(process.stderr);

process.on('message', (msg) => {
  const { id, args: jobArgs, dir, build, targetMode = null, adbSerial = '', simUdid = '' } = msg;
  const parsed = parseCliArgs(jobArgs);
  if (parsed.error) {
    process.send({ id, code: 2, out: `error: ${parsed.error}\n` });
    return;
  }

  let out = '';
  const append = (chunk, encoding, cb) => {
    if (typeof encoding === 'function') {
      cb = encoding;
      encoding = undefined;
    }
    out += Buffer.isBuffer(chunk) ? chunk.toString(encoding) : String(chunk);
    if (cb) cb();
    return true;
  };

  let exitCode = null;
  const prevGoFlags = process.env.GOFLAGS;
  // Examples are only compiled (never executed); disabling Go inlining for the
  // main package cuts `go tool compile` peak RAM by >3x on huge examples so
  // 7 GB macOS CI runners don't thrash swap and time out.
  if (build) process.env.GOFLAGS = `${prevGoFlags ?? ''} -gcflags=-l`.trim();
  process.chdir(dir);
  process.stdout.write = append;
  process.stderr.write = append;
  process.exit = (code) => {
    throw new ExitSignal(code ?? 0);
  };

  try {
    run({
      source: parsed.source,
      output: parsed.output,
      scriptMode: false,
      tsCode: null,
      parse: parseAstJson,
      typeCheck: parsed.noTypeCheck ? null : (fileName) => checker.typeCheck(fileName, typesDir, parsed.allowJs),
      vendorDir,
      target: parsed.target,
      release: parsed.release,
      gui: parsed.gui,
      cover: parsed.cover,
      profile: parsed.profile,
      emitGo: parsed.emitGo,
      seaConfig: parsed.seaConfig,
      allowJs: parsed.allowJs
    });
  } catch (err) {
    if (err instanceof ExitSignal) {
      exitCode = err.code;
    } else {
      out += (err && err.stack) || String(err);
      exitCode = 1;
    }
  } finally {
    if (prevGoFlags === undefined) delete process.env.GOFLAGS;
    else process.env.GOFLAGS = prevGoFlags;
    process.stdout.write = origStdoutWrite;
    process.stderr.write = origStderrWrite;
    process.exit = origExit;
    // Leave dir before the coordinator removes it (Windows locks a process's cwd)
    process.chdir(root);
  }

  if (exitCode !== null) {
    process.send({ id, code: exitCode, out });
    return;
  }

  if (build) {
    process.send({ id, code: 0, out });
    return;
  }

  const targetExe = targetMode ? 'native' : exeName;
  const localBin = path.join(dir, 'dist', targetExe);

  if (targetMode === 'android') {
    const adbBase = adbSerial ? ['-s', adbSerial] : [];
    const remoteDir = `/data/local/tmp/tn-conf-${process.pid}-${id}`;
    const runAdb = (adbArgs) =>
      new Promise((resolve) => {
        const p = spawn('adb', [...adbBase, ...adbArgs]);
        let stepOut = '';
        p.stdout.on('data', (d) => (stepOut += d));
        p.stderr.on('data', (d) => (stepOut += d));
        p.on('error', (err) => resolve({ code: 1, out: `${stepOut}\n${err.message}` }));
        p.on('close', (code) => resolve({ code: code ?? 1, out: stepOut }));
      });
    (async () => {
      const mk = await runAdb(['shell', `mkdir -p ${remoteDir}`]);
      if (mk.code !== 0) {
        process.send({ id, code: mk.code, out: `${out}${mk.out}` });
        return;
      }
      const push = await runAdb(['push', localBin, `${remoteDir}/native`]);
      if (push.code !== 0) {
        await runAdb(['shell', `rm -rf ${remoteDir}`]);
        process.send({ id, code: push.code, out: `${out}${push.out}` });
        return;
      }
      const exec = await runAdb([
        'shell',
        `chmod +x ${remoteDir}/native && cd ${remoteDir} && TMPDIR=${remoteDir} ./native; rc=$?; rm -rf ${remoteDir}; exit $rc`
      ]);
      process.send({ id, code: exec.code, out: `${out}${exec.out}` });
    })();
    return;
  }

  if (targetMode === 'ios') {
    const child = spawn('xcrun', ['simctl', 'spawn', simUdid, localBin], { cwd: dir });
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', (err) => {
      process.send({ id, code: 1, out: `${out}\n${err.message}` });
    });
    child.on('close', (code) => {
      process.send({ id, code: code ?? 1, out });
    });
    return;
  }

  const child = spawn(localBin, [], { cwd: dir });
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  child.on('error', (err) => {
    process.send({ id, code: 1, out: `${out}\n${err.message}` });
  });
  child.on('close', (code) => {
    process.send({ id, code: code ?? 1, out });
  });
});
