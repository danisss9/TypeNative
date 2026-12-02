// perf: `#private` fields and methods, `static #` counters and `#x in obj` brand checks on class instances
import { performance } from 'node:perf_hooks';

class Counter {
  static #created = 0;
  #count = 0;
  #step: number;

  constructor(step: number) {
    this.#step = step;
    Counter.#created++;
  }

  #bump(): number {
    this.#count = (this.#count + this.#step) & 1023;
    return this.#count;
  }

  tick(): number {
    return this.#bump() + (this.#count & 7);
  }

  static isCounter(o: object): boolean {
    return #count in o;
  }

  static get created(): number {
    return Counter.#created;
  }
}

const counters: Counter[] = [];
for (let i = 0; i < 256; i++) counters.push(new Counter((i & 15) + 1));
const others: object[] = [{}, new Counter(1), { count: 1 }, counters[3]];

const start = performance.now();
let total = 0;
for (let pass = 0; pass < 150_000; pass++) {
  for (let i = 0; i < counters.length; i++) total += counters[i].tick();
  if (Counter.isCounter(others[pass & 3])) total++;
}
const elapsed = performance.now() - start;

console.log(`checksum: ${total + Counter.created}`);
console.log(`elapsed: ${elapsed.toFixed(2)} ms`);
