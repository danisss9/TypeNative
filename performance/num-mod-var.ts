// perf: `%` on integer operands with runtime-variable divisors
import { performance } from 'node:perf_hooks';

const divisors = [97, 101, 103, 107, 109, 113, 127, 131];
const n = 20_000_000;

const start = performance.now();
let sum = 0;
let k = 7;
for (let i = 0; i < n; i++) {
  const d = divisors[i & 7];
  sum += (i * 31 + k) % d;
  k = (k + 13) % d;
}
const elapsed = performance.now() - start;

console.log(`checksum: ${sum}`);
console.log(`elapsed: ${elapsed.toFixed(2)} ms`);
