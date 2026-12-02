// perf: `localeCompare` and a reused `Intl.Collator` sorting words, plus `normalize('NFC')` on accented text
import { performance } from 'node:perf_hooks';

const stems = ['apple', 'Banana', 'cherry', 'délice', 'Éclair', 'fig', 'grape', 'hazel', 'ïle', 'jade'];
const words: string[] = [];
for (let i = 0; i < 400; i++) words.push(stems[i % 10] + String.fromCharCode(97 + ((i * 7) % 26)) + (i & 15));
const collator = new Intl.Collator('en', { sensitivity: 'base' });
const decomposed = 'café déjà vu näive';

const start = performance.now();
let total = 0;
for (let pass = 0; pass < 160; pass++) {
  const a = [...words].sort((x, y) => x.localeCompare(y));
  const b = [...words].sort(collator.compare);
  total += a[pass % a.length].length + b[(pass * 3) % b.length].charCodeAt(0);
  for (let i = 0; i < 200; i++) total += decomposed.normalize('NFC').length;
}
const elapsed = performance.now() - start;

console.log(`checksum: ${total}`);
console.log(`elapsed: ${elapsed.toFixed(2)} ms`);
