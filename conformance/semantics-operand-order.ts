// Operands are evaluated left to right: a variable or property read before a
// call that changes it keeps the earlier value (binary operators, arguments, literals)
let g = 0;
function touch(): number { g += 10; return 1; }
const r1 = g + touch();
let h = 5;
const bump = () => { h = 100; return 1; };
const r2 = h * bump();
const obj = { v: 1 };
function setV(): number { obj.v = 50; return 2; }
const r3 = obj.v + setV();
console.log(r1, g, r2, r3);
let g2 = 0;
function touch2(): number { g2 += 10; return 1; }
let t2 = 0;
for (let i = 0; i < 3; i++) t2 += g2 * 2 + touch2();
let c2 = 1;
const inc2 = (): number => ++c2;
const s2 = `${c2}-${inc2()}`;
const arr2 = [c2, inc2(), c2];
const cmp2 = c2 < inc2();
let str2 = 'a';
function app2(): string { str2 += 'b'; return 'c2'; }
const joined2 = str2 + app2() + str2;
console.log(t2, g2, s2, arr2.join(), cmp2, joined2);
const o3 = { v: 1, w: 2 };
function setV3(): number { o3.v = 50; return 2; }
function f3(a: number, b: number, c: number): number { return a * 100 + b * 10 + c; }
let k3 = 1;
const bumpK3 = (): number => { k3 = 7; return 0; };
const r3b = { first: k3, mid: bumpK3(), last: k3 };
class C3 { n = 1; next(): number { this.n = 9; return 1; } sum(): number { return this.n + this.next() + this.n; } }
console.log(o3.v + setV3(), f3(o3.w, setV3(), o3.v), JSON.stringify(r3b), new C3().sum(), f3(k3, bumpK3(), k3));
