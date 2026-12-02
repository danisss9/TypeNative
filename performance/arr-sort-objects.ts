// perf: `Array.prototype.sort` on typed objects with a multi-key comparator
import { performance } from 'node:perf_hooks';

interface RecordItem {
  group: number;
  score: number;
  id: number;
}

const source: RecordItem[] = [];
let seed = 98765;
for (let i = 0; i < 350_000; i++) {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  source.push({
    group: seed % 64,
    score: (seed >> 6) % 10000,
    id: i
  });
}

const start = performance.now();
const arr = source.slice();
arr.sort((a, b) => (a.group - b.group) || (b.score - a.score) || (a.id - b.id));
const elapsed = performance.now() - start;

const mid = arr[arr.length >> 1];
console.log(`checksum: ${arr[0].id + mid.id + arr[arr.length - 1].id + mid.score}`);
console.log(`elapsed: ${elapsed.toFixed(2)} ms`);
