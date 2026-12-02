// perf: `Array.from({ length }, fn)`, `Array.from(iterable, fn)`, `new Array(n).fill`, `Array.of` and `at(-1)`
import { performance } from 'node:perf_hooks';

const source = new Set<number>();
for (let i = 0; i < 64; i++) source.add(i * 3);

const start = performance.now();
let total = 0;
for (let pass = 0; pass < 40_000; pass++) {
  const n = 16 + (pass & 31);
  const squares = Array.from({ length: n }, (_, i) => i * i);
  const zeros = new Array<number>(n).fill(pass & 7);
  const fromSet = Array.from(source, (v) => v + 1);
  const small = Array.of(pass & 15, n, 3);
  total += squares.at(-1)! + zeros[n >> 1] + fromSet.at(-2)! + small.at(1)! + squares.length;
}
const elapsed = performance.now() - start;

console.log(`checksum: ${total}`);
console.log(`elapsed: ${elapsed.toFixed(2)} ms`);
