// Dynamic property inline caches: transition stores (constructor adds),
// string-value stores, megamorphic load sites (more shapes than the PIC
// holds), and Map/Set method dispatch through any-typed values.

// 1. Repeated constructor-style adds share shape transitions
function makeNode(kind: number, name: string): any {
  const n: any = {};
  n.kind = kind;
  n.name = name;
  n.parent = undefined;
  n.flags = 0;
  return n;
}
let sum = 0;
for (let i = 0; i < 200; i++) {
  const n = makeNode(i, 'n' + i);
  n.extra = i * 2;
  sum += n.kind + n.flags + n.extra;
  if (n.name !== 'n' + i || n.parent !== undefined) throw new Error('transition store lost a value');
}
assert(sum === 200 * 199 / 2 + 2 * (200 * 199 / 2), 'transition adds keep every value');

// 2. String stores onto existing keys, mixed with numbers / bools / objects
const o: any = { a: 1, b: 'x', c: true };
for (let i = 0; i < 100; i++) {
  o.a = 's' + i;
  o.b = i;
  o.c = i % 2 === 0;
  o.d = { nested: i };
}
assert(o.a === 's99' && o.b === 99 && o.c === false && o.d.nested === 99, 'mixed-type stores keep last values');
const ascii: any = {};
ascii.text = 'hello';
assert(ascii.text.length === 5, 'ascii string length');
ascii.text = 'héllo';
assert(ascii.text.length === 5, 'non-ascii string length');

// 3. Megamorphic load site: one property read across many shapes
function readKind(x: any): number {
  return x.kind;
}
const shapes: any[] = [
  { kind: 1 },
  { a: 0, kind: 2 },
  { a: 0, b: 0, kind: 3 },
  { a: 0, b: 0, c: 0, kind: 4 },
  { a: 0, b: 0, c: 0, d: 0, kind: 5 },
  { a: 0, b: 0, c: 0, d: 0, e: 0, kind: 6 },
  { z: 0, kind: 7 },
  { kind: 8, y: 0 },
];
let kindSum = 0;
for (let round = 0; round < 50; round++) {
  for (const s of shapes) kindSum += readKind(s);
}
assert(kindSum === 50 * 36, 'megamorphic reads return the right slot per shape');

// 4. Map methods through any (dynamic dispatch fast path)
const m: any = new Map<string, number>();
m.set('a', 1);
m.set('b', 2);
assert(m.get('a') === 1 && m.get('b') === 2, 'any Map get');
assert(m.has('a') === true && m.has('z') === false, 'any Map has');
assert(m.delete('a') === true && m.delete('a') === false, 'any Map delete');
assert(m.get('a') === undefined, 'deleted key is undefined');
m.set('c', 3);
assert(m.size === 2, 'any Map size');
const m2: any = new Map<any, any>();
const objKey = { id: 1 };
m2.set(objKey, 'v');
assert(m2.get(objKey) === 'v', 'any-key Map get by object identity');
assert(m2.has(objKey) === true, 'any-key Map has');

// 5. Set methods through any
const st: any = new Set<number>();
st.add(1);
st.add(2);
st.add(1);
assert(st.size === 2 && st.has(1) === true && st.has(3) === false, 'any Set add/has');
assert(st.delete(1) === true && st.has(1) === false, 'any Set delete');

// 6. An expando method named get on a Map must still win over the fast path
// (the map reaches the call site as a plain any value, so dispatch is dynamic;
// an any-key Map keeps added function properties beside it, as expandos)
const holder: any = {};
holder.m = new Map<any, any>();
holder.m.set('k', 5);
holder.m.get = (k: string) => 99;
assert(holder.m.get('k') === 99, 'expando get overrides Map.get');
assert(holder.m.has('k') === true, 'Map.has still works beside an expando get');

// 7. A plain object's own function properties named get/set are not Map dispatch
const rec: any = { get: (k: string) => 'got:' + k, set: 42 };
assert(rec.get('x') === 'got:x', 'plain object get property');
assert(rec.set === 42, 'plain object set property');

// 8. forEach / keys / values / entries still work through any
const m3: any = new Map<string, number>([['a', 1], ['b', 2]]);
let feSum = 0;
m3.forEach((v: number, k: string) => { feSum += v + k.length; });
assert(feSum === 5, 'any Map forEach');
assert([...m3.keys()].join(',') === 'a,b', 'any Map keys');
assert([...m3.values()].join(',') === '1,2', 'any Map values');

console.log('semantics-dynamic-ic ok');