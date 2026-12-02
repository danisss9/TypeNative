// A required T | null field holding null is written as null by JSON.stringify,
// for an object, array or primitive T, on interfaces and class fields
interface Dims { w: number; h: number }
interface Item { id: number; nul: Dims | null; s: string | null; n: number | null }
const a: Item = { id: 1, nul: null, s: null, n: null };
const b: Item = { id: 2, nul: { w: 1, h: 2 }, s: 'x', n: 3 };
console.log(JSON.stringify([a, b]));
interface Dims2 { w: number; h: number }
interface Item2 { id: number; nul: Dims2 | null; s: string | null; list: number[] | null; opt?: Dims2; optn?: Dims2 | null }
const a2: Item2 = { id: 1, nul: null, s: null, list: null };
const b2: Item2 = { id: 2, nul: { w: 1, h: 2 }, s: 'x', list: [1], opt: { w: 0, h: 0 } };
class Node2 { next: Node2 | null = null; v = 1; }
const n = new Node2(); n.next = new Node2();
console.log(JSON.stringify([a2, b2]), JSON.stringify(a2, null, 1).length, JSON.stringify(n));
const back = JSON.parse(JSON.stringify(a2)) as Item2;
console.log(back.nul === null, back.list === null, JSON.stringify(back));
