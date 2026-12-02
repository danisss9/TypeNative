// perf: `try`/`catch` with `Error` thrown across a helper call and reading `e.message`
import { performance } from 'node:perf_hooks';

function validate(i: number): number {
  if ((i & 511) === 0) throw new Error('err:' + i);
  return (i * 3) & 31;
}

function step(i: number): number {
  return validate(i) + 1;
}

const n = 10_000_000;

const start = performance.now();
let total = 0;
let msgLen = 0;
for (let i = 0; i < n; i++) {
  try {
    total += step(i);
  } catch (e: any) {
    msgLen += e.message.length;
  }
}
const elapsed = performance.now() - start;

console.log(`checksum: ${total + msgLen}`);
console.log(`elapsed: ${elapsed.toFixed(2)} ms`);
