// -0 prints as 0; an int32-typed local assigned a fraction keeps it; a throw in a
// loop of a function called inside try reaches the catch
const z = -0;
console.log(String(z), `${z}`, '' + z, (-0).toString(), `${0 * -1}:${1}`);
let h = 0;
for (let i = 0; i < 3; i++) h ^= i;
h = 1.5;
console.log(h);
class Acc {
  #n = 5;
  #x = 2;
  bump(v: number): number { this.#n = (this.#n + v) & 0xffff; return this.#n; }
  frac(): number { this.#x = 1.5; return this.#x; }
}
const acc = new Acc();
console.log(acc.bump(70000), acc.frac());
function f(n: number): number {
  for (let i = 0; i < n; i++) {
    if (i === 3) throw new Error('loop ' + i);
  }
  return n;
}
function g(n: number): number {
  return f(n) + 1;
}
let t = 0;
for (let k = 0; k < 6; k++) {
  try {
    t += g(k);
  } catch (e: any) {
    t += 100;
    console.log('caught', e.message);
  }
}
console.log(t);
