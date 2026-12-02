// A missing Map key's get(), and find() / findLast() with no match, read as undefined
// where the value shows (printed, stored, returned); !, ?? and comparisons are unchanged
const m0 = new Map<string, number>([['a', 1]]);
const n = new Map<number, string>([[1, 'x']]);
const o = new Map<string, boolean>();
console.log(m0.get('a'), m0.get('zz'), n.get(2), o.get('q'), m0.get('zz') === undefined, (m0.get('zz') ?? -1));
const v = m0.get('zz');
console.log(v, typeof v, String(m0.get('b')));
const m = new Map<string, number>([['a', 1], ['b', 2]]);
const s = new Map<number, string>([[1, 'one']]);
let total = 0;
for (const k of ['a', 'b', 'c']) {
  const v = m.get(k);
  if (v !== undefined) total += v;
  if (v) total += 10;
  const w = m.get(k) ?? 0;
  total += w + (m.get(k) || 5) + (m.has(k) ? m.get(k)! : 0);
}
function look(k: string): number | undefined { return m.get(k); }
function len(k: number): number { const t = s.get(k); return t === undefined ? -1 : t.length; }
const arr = [3, 7, 9];
const big = arr.find((x) => x > 5);
const none = arr.findLast((x) => x > 50);
const words = ['x', 'yy'];
const found = words.find((w) => w.length > 1);
console.log(total, look('a'), look('z'), len(1), len(2), big, none, found, typeof m.get('q'), `${m.get('a')}-${m.get('q')}`, [m.get('a'), m.get('q')]);
const flags = new Map<string, boolean>([['t', true]]);
console.log(flags.get('t'), flags.get('f'), !flags.get('f'), JSON.stringify({ v: m.get('q'), w: m.get('a') }));
const arr3 = [1, 2, 3];
const f3 = arr3.find((x) => x > 5);
console.log(f3, arr3.find((x) => x > 5), arr3.at(10));
function opt(): number | undefined { return undefined; }
const q = opt();
console.log(q);
const a4 = [1, 2];
const x4: (number | undefined)[] = [a4.at(0), a4.at(9)];
console.log([a4.at(0), a4.at(9)], x4);
const sa = [1, 5];
const st = Float64Array.of(1, 5);
const sw = ['x', 'yy'];
console.log(sa.find((v) => v > 6) === undefined, sa.find((v) => v > 2) === undefined, sa.findLast((v) => v > 9) == null, sa.findLast((v) => v > 0) != null);
console.log(st.find((v) => v > 6) === undefined, st.find((v) => v > 2) !== undefined, st.findLast((v) => v > 9) === undefined);
console.log(sw.find((x) => x.length > 5) === undefined, sw.find((x) => x.length > 1) ?? 'none', sw.find((x) => x.length > 5) ?? 'none');
const sfound = sa.find((v) => v > 2);
if (sfound !== undefined) console.log('sfound', sfound + 1);
const st2 = Float64Array.of(3);
console.log(sa.find((v) => v > 9) ?? -1, sa.find((v) => v > 2) ?? -1, st2.find((v) => v > 9) ?? -2, sa.findLast((v) => v > 9) ?? 7);
const tf = Float64Array.of(1, 5, 9);
console.log(tf.find((v) => v > 6), tf.find((v) => v > 60), tf.find((v) => v > 6)! + 1);
