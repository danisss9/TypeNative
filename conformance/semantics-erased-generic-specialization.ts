// Erased-generic typed specialization: a call to an erased-generic function
// with concretely typed read-only array arguments runs a specialized copy of
// the callee (T bound to the concrete Go type), so the array passes without
// the O(n) box-and-copy conversion through []interface{}. Semantics must be
// identical to the erased path: values, callbacks, recursion, nullable
// arrays, and the caller's array left untouched.

// 1. Read-only binary search over number[] (T concrete, U stays any)
function search<T, U>(array: readonly T[], value: T, sel: (v: T) => U, cmp: (a: U, b: U) => number): number {
  let low = 0;
  let high = array.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const c = cmp(sel(array[mid]), sel(value));
    if (c < 0) low = mid + 1;
    else if (c > 0) high = mid - 1;
    else return mid;
  }
  return ~low;
}
function id<T>(v: T): T { return v; }
function cmpValues<T>(a: T, b: T): number { return a === b ? 0 : a < b ? -1 : 1; }
const nums = [1, 3, 5, 7, 9];
assert(search(nums, 5, id, cmpValues) === 2, 'specialized search finds exact element');
assert(search(nums, 4, id, cmpValues) === ~2, 'specialized search returns complement of insertion point');
assert(search(nums, 0, id, cmpValues) === ~0, 'specialized search below range');
assert(search(nums, 99, id, cmpValues) === ~5, 'specialized search above range');
assert(nums.length === 5 && nums.join(',') === '1,3,5,7,9', 'read-only array argument is not mutated');

// 2. A second binding of the same function (string[]) gets its own clone
const strs = ['a', 'c', 'e'];
assert(search(strs, 'c', id, cmpValues) === 1, 'string-bound specialization finds element');
assert(search(strs, 'd', id, cmpValues) === ~2, 'string-bound specialization insertion point');

// 3. Inline callbacks adapt to the concrete element type
assert(search(nums, 7, (v) => v * 2, (a, b) => a - b) === 3, 'inline callbacks adapt to typed elements');

// 4. Recursion through the specialized clone stays specialized
function recSum<T>(xs: readonly T[], i: number, n: (v: T) => number): number {
  if (i >= xs.length) return 0;
  return n(xs[i]) + recSum(xs, i + 1, n);
}
assert(recSum(nums, 0, (v) => v) === 25, 'recursive specialized sum');
assert(recSum(strs, 0, (s) => s.length) === 3, 'recursive specialized sum over strings');

// 5. Object element binding (T = *Item)
interface Item { k: number; label: string }
function findByKey<T>(xs: readonly T[], key: (v: T) => number, want: number): T | undefined {
  for (const x of xs) if (key(x) === want) return x;
  return undefined;
}
const items: Item[] = [{ k: 10, label: 'x' }, { k: 20, label: 'y' }];
assert(findByKey(items, (it) => it.k, 20)?.label === 'y', 'object-bound specialization finds item');
assert(findByKey(items, (it) => it.k, 30) === undefined, 'object-bound specialization missing item');

// 6. Nullable read-only array parameter (T[] | undefined), T erased by a callback
function pick<T>(xs: readonly T[] | undefined, sel: (v: T) => boolean, fallback: T): T {
  if (xs) for (const x of xs) if (sel(x)) return x;
  return fallback;
}
assert(pick(nums, (v) => v > 4, 0) === 5, 'nullable array specialization present');
assert(pick(undefined, (v) => v > 4, 42) === 42, 'nullable array specialization undefined');
const emptyNums: number[] = [];
assert(pick(emptyNums, (v) => v > 4, 42) === 42, 'nullable array specialization empty');

// 7. A mutated array parameter keeps the write-back path (no specialization)
function pushTwice<T>(xs: T[], v: T): void { xs.push(v); xs.push(v); }
const grow = [1];
pushTwice(grow, 2);
assert(grow.join(',') === '1,2,2', 'mutated generic array writes back to the caller');

// 8. The erased original still serves calls with any-typed arrays
const anyArr: any[] = [2, 4, 6];
assert(search(anyArr, 4, id, cmpValues) === 1, 'any[] call keeps the erased path');

// 9. Optional offset argument omitted and passed
function searchFrom<T>(xs: readonly T[], v: T, cmp: (a: T, b: T) => number, offset?: number): number {
  let low = offset ?? 0;
  let high = xs.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const c = cmp(xs[mid], v);
    if (c < 0) low = mid + 1;
    else if (c > 0) high = mid - 1;
    else return mid;
  }
  return ~low;
}
assert(searchFrom(nums, 7, cmpValues) === 3, 'omitted optional offset');
assert(searchFrom(nums, 3, cmpValues, 2) === ~2, 'passed optional offset');

// 10. String enum array bound to T with T | undefined return (utilities.ts tryExtractTSExtension)
enum Ext { Ts = '.ts', Dts = '.d.ts', Tsx = '.tsx' }
const exts: readonly Ext[] = [Ext.Ts, Ext.Dts, Ext.Tsx];
function findFirst<T>(xs: readonly T[] | undefined, pred: (v: T) => boolean): T | undefined {
  if (xs) for (const x of xs) if (pred(x)) return x;
  return undefined;
}
function extractExt(name: string): string | undefined {
  return findFirst(exts, (e) => name.endsWith(e));
}
assert(extractExt('foo.tsx') === '.tsx', 'string enum specialization returns matching member');
assert(extractExt('foo.js') === undefined, 'string enum specialization returns undefined on miss');

console.log('semantics-erased-generic-specialization ok');