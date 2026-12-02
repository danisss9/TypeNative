// perf: polymorphic and megamorphic property reads and writes on `any` objects across 6 shapes
import { performance } from 'node:perf_hooks';

const items: any[] = [];
for (let i = 0; i < 6_000; i++) {
  const k = i % 6;
  if (k === 0) items.push({ price: i % 100, weight: 1 });
  else if (k === 1) items.push({ tag: 'a', price: i % 100, weight: 2 });
  else if (k === 2) items.push({ id: i, tag: 'b', price: i % 100, weight: 3 });
  else if (k === 3) items.push({ weight: 4, price: i % 100, flag: true });
  else if (k === 4) items.push({ a: 1, b: 2, price: i % 100, weight: 5 });
  else items.push({ x: 0, y: 1, z: 2, price: i % 100, weight: 6 });
}

const start = performance.now();
let total = 0;
for (let pass = 0; pass < 1500; pass++) {
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const p = it.price;
    total += p + it.weight;
    it.price = p < 99 ? p + 1 : 0;
  }
}
const elapsed = performance.now() - start;

console.log(`checksum: ${total}`);
console.log(`elapsed: ${elapsed.toFixed(2)} ms`);
