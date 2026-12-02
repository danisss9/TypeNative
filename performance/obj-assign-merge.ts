// perf: `Object.assign`, `Object.fromEntries`, `Object.freeze` and `{ ...a, ...b }` merges of small config objects
import { performance } from 'node:perf_hooks';

interface Config {
  host: string;
  port: number;
  retries: number;
  secure: boolean;
}

interface Overrides {
  host?: string;
  port?: number;
  retries?: number;
  secure?: boolean;
}

const defaults: Config = Object.freeze({ host: 'localhost', port: 80, retries: 3, secure: false });
const overrides: Overrides[] = [{ port: 8080 }, { retries: 5, secure: true }, { host: 'example.com' }, {}];
const pairs: [string, number][] = [['a', 1], ['b', 2], ['c', 3], ['d', 4]];

const start = performance.now();
let total = 0;
for (let pass = 0; pass < 400_000; pass++) {
  const o = overrides[pass & 3];
  const merged: Config = { ...defaults, ...o };
  const assigned = Object.assign({}, defaults, o) as Config;
  const table = Object.fromEntries(pairs) as Record<string, number>;
  total += merged.port + assigned.retries + (merged.secure ? 1 : 0) + merged.host.length + table['c'];
}
const elapsed = performance.now() - start;

console.log(`checksum: ${total}`);
console.log(`elapsed: ${elapsed.toFixed(2)} ms`);
