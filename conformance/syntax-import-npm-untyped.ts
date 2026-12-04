// conformance-flags: --allow-js
// Import an untyped plain JavaScript package (no .d.ts): compiled onto dynamic values under --allow-js
import fixture, { add, greet, total, VERSION } from 'untyped-js-fixture';

assert(add(1, 2) === 3, `add numbers: ${add(1, 2)}`);
assert(add('a', 'b') === 'ab', `add strings: ${add('a', 'b')}`);

const greeting = greet('world');
assert(greeting.message === 'hello world', `greet message: ${greeting.message}`);
assert(greeting.length === 5, `greet length: ${greeting.length}`);

const cart = [
  { price: 2, qty: 3 },
  { price: 1.5, qty: 2 }
];
assert(total(cart) === 9, `total: ${total(cart)}`);

assert(VERSION === '1.0.0', `VERSION: ${VERSION}`);
assert(fixture.add(4, 5) === 9, `default export add: ${fixture.add(4, 5)}`);
assert(fixture.VERSION === '1.0.0', `default export VERSION: ${fixture.VERSION}`);
