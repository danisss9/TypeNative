# Performance probes

Micro-benchmarks for TypeNative's hot paths. [conformance/](../conformance/)
proves that a construct compiles correctly, and this folder measures how fast the
compiled code runs. Each probe is one small standalone TypeScript program that
exercises one construct (string `+=`, `Map` lookups, `switch` over a
discriminated union, `any` property access, …) and runs unchanged under Node.js
and as a TypeNative binary. A transpiler or runtime change can then be measured
on the exact path it touches, instead of only through whole programs like
[examples/marked-cli](../examples/marked-cli/) where no single hot spot stands
out.

## Running

From a checkout, after `npm run build`:

```sh
npm run perf                                   # every probe, 7 interleaved runs each
node scripts/performance.mjs str               # only probes whose name contains "str"
node scripts/performance.mjs map --runs 15     # more runs for a tighter median
node scripts/performance.mjs --write           # also update the results table below
node scripts/performance.mjs --native          # compile with the self-hosted binary
```

The runner ([scripts/performance.mjs](../scripts/performance.mjs)) builds each
probe once with the TypeNative CLI. It then runs the probe under Node.js and as
the native binary, alternating which runtime goes first in each round. It
prints a markdown table of the in-program timings. A probe stops taking more
rounds once its native runs have used 15 s, so a pathological probe can't stall
the suite. Those rows show how many runs they got.

The runner fails (exit 1) only when a probe doesn't build, crashes, or prints a
different `checksum` under the two runtimes. A slow probe never fails it,
because slowness is the thing being measured.

`--write` replaces the rows of the probes that ran inside the results region
below, keeps the other rows, and refreshes the environment line. Run the full
suite on an idle machine before committing new numbers.

## Writing a probe

A probe is `performance/<area>-<name>.ts`. Areas: `num`, `bigint`, `str`,
`arr`, `typed`, `buf`, `map`, `set`, `obj`, `class`, `union`, `any`, `fn`,
`gen`, `iter`, `regex`, `json`, `date`, `intl`, `temporal`, `exc`, `events`, `async`, `stream`, `url`, `crypto`, `zlib`, `sqlite`, `wasm`.

```ts
// perf: one line saying what this measures (shown in the results table)
import { performance } from 'node:perf_hooks';

const input = /* build the input here, outside the timed region */;

const start = performance.now();
let total = 0;
/* the hot loop, folding its results into total */
const elapsed = performance.now() - start;

console.log(`checksum: ${total}`);
console.log(`elapsed: ${elapsed.toFixed(2)} ms`);
```

- **Line 1** must be `// perf: <description>`. The table's "Measures" column
  is read from it.
- **Time only the hot loop.** Process startup is excluded on purpose, because
  [examples/hello-world](../examples/hello-world/) already measures that.
- **Derive the checksum from the work**, so neither compiler can drop the loop.
  The runner compares the checksums, which also catches wrong results.
- **Size it for Node.js at roughly 100–500 ms.** Shorter runs are noisy. If
  TypeNative takes many seconds on it, that is a finding: shrink the probe only
  until a run takes a few seconds, and note it below.
- **Measure one thing.** Keep `%` out of hot loops: it compiles to Go's slow
  `math.Mod` and would swamp whatever the probe is
  about. Use `i & 1023` and friends instead.
- Keep it standalone (no local imports), like the conformance probes.

## Methodology and caveats

- Numbers are the program's own `performance.now()` timings, never spawn-to-exit
  times. Speedups compare medians, and the minimums are listed too because they
  are the most stable figure on a noisy machine.
- Background load skews results a lot. A self-hosted compile or a .NET build
  running in the background cut both runtimes about 3x on the reference
  machine. Interleaving the runtimes spreads drift across both, but it can't
  remove load, so check that the machine is idle before trusting a run.
- Micro-benchmarks flatter JITs: V8 optimizes these tight loops with type
  feedback that a large program rarely gets. Use the ratios here to rank hot
  paths against each other and to track them over time. They are not a
  prediction for whole programs; see [examples/](../examples/) for those.
- To find out *why* a probe (or any program) is slow, build it with `--profile`:
  the binary writes a CPU profile to `$TYPENATIVE_CPUPROFILE` (default
  `cpu.pprof`) when it exits. Read it with `go tool pprof -top -cum <exe> <profile>`.
  For example, `node bin/cli.js --source performance/num-bitwise.ts --output bw.exe --profile`.
  `--emit-go <dir>` shows the Go the profile's lines refer to.

## Results

<!-- perf-results:start -->

Last run 2026-12-04: Windows_NT 10.0.26300, AMD Ryzen 5 7600 6-Core Processor, Node v26.13.0, go1.27.4 windows/amd64, TypeNative 0.8.0, 7 interleaved runs per probe.

| Probe | Measures | Node ms (min / median) | TypeNative ms (min / median) | TypeNative vs Node (median) |
| ----- | -------- | ---------------------: | ---------------------------: | :-------------------------- |
| [gen-async](gen-async.ts) | `async function*` generators consumed with `for await…of` | 51.5 / 53.0 | 0.5 / 0.5 | **106.0x faster** |
| [async-await](async-await.ts) | `await` chains of async functions that resolve immediately | 96.0 / 98.2 | 5.6 / 5.7 | **17.3x faster** |
| [gen-for-of](gen-for-of.ts) | sync generators (a method, `*[Symbol.iterator]()`, `yield*`) consumed by `for…of` | 51.2 / 51.7 | 4.6 / 4.7 | **11.0x faster** |
| [fn-closures](fn-closures.ts) | creating closures over mutable state and calling them indirectly | 137 / 138 | 15.8 / 16.9 | **8.2x faster** |
| [obj-alloc](obj-alloc.ts) | allocating many short-lived object literals and class instances | 63.0 / 64.2 | 12.1 / 12.8 | **5.0x faster** |
| [iter-helpers](iter-helpers.ts) | ES2025 iterator helpers (`filter` / `map` / `take` / `drop` / `reduce` / `toArray`) on generators and `Iterator.from(array)` | 65.2 / 65.8 | 15.3 / 15.8 | **4.2x faster** |
| [arr-hof](arr-hof.ts) | `map` / `filter` / `reduce` / `some` chains with closure callbacks | 85.7 / 86.6 | 27.2 / 27.7 | **3.1x faster** |
| [arr-for-of](arr-for-of.ts) | `for…of`, `forEach`, `find` / `findIndex` and `entries()` over arrays of objects | 53.7 / 54.5 | 16.9 / 17.5 | **3.1x faster** |
| [obj-keys-entries](obj-keys-entries.ts) | `Object.keys` / `values` / `entries` and `for…in` over typed objects and class instances | 74.0 / 75.8 | 23.8 / 24.7 | **3.1x faster** |
| [arr-sort](arr-sort.ts) | `sort` of numbers with a comparator and of strings in default order | 104 / 115 | 37.7 / 38.3 | **3.0x faster** |
| [date-format](date-format.ts) | `new Date(ms)`, UTC getters, `toISOString` and `Date.parse` (timestamps in log lines) | 81.9 / 82.7 | 31.0 / 31.6 | **2.6x faster** |
| [gen-next](gen-next.ts) | generators driven by hand (`.next()`), spread `[...gen()]` and stored in a variable before `for…of` | 43.7 / 44.3 | 17.4 / 18.9 | **2.3x faster** |
| [obj-spread-destructure](obj-spread-destructure.ts) | object spread `{ ...p, x }`, destructuring with defaults, and array-destructuring swaps | 49.9 / 50.4 | 21.8 / 22.3 | **2.3x faster** |
| [typed-array](typed-array.ts) | `Float64Array` / `Int32Array` / `Uint8Array` indexed loops, `subarray`, `set` and `fill` | 58.1 / 59.2 | 29.6 / 30.0 | **2.0x faster** |
| [temporal-arith](temporal-arith.ts) | `Temporal.PlainDateTime` and `Temporal.Instant` parsing, `add`, `until` and comparisons | 35.4 / 36.0 | 19.4 / 20.0 | **1.8x faster** |
| [crypto-hash-cipher](crypto-hash-cipher.ts) | `node:crypto` `createHash('sha256')`, `createHmac` and AES-256-GCM `createCipheriv` / `createDecipheriv` | 66.1 / 67.9 | 36.1 / 38.2 | **1.8x faster** |
| [arr-from-fill](arr-from-fill.ts) | `Array.from({ length }, fn)`, `Array.from(iterable, fn)`, `new Array(n).fill`, `Array.of` and `at(-1)` | 75.6 / 76.6 | 42.5 / 43.6 | **1.8x faster** |
| [exc-throw-rare](exc-throw-rare.ts) | `try`/`catch`/`finally` in a hot loop where nothing throws | 192 / 192 | 117 / 119 | **1.6x faster** |
| [class-dispatch](class-dispatch.ts) | virtual method calls through an abstract base class and an interface | 67.1 / 67.7 | 43.3 / 43.9 | **1.5x faster** |
| [union-switch](union-switch.ts) | evaluating an expression tree of a discriminated union with `switch (e.kind)` | 88.7 / 91.0 | 56.6 / 59.9 | **1.5x faster** |
| [fn-rest-spread](fn-rest-spread.ts) | rest parameters, spread arguments `f(...args)`, default parameters and `.call` / `.apply` / `.bind` | 72.2 / 72.4 | 50.0 / 51.0 | **1.4x faster** |
| [num-arith-loop](num-arith-loop.ts) | tight float64 loop with `%`, `*` and `Math.floor` | 73.0 / 73.4 | 53.5 / 54.4 | **1.4x faster** |
| [str-split-join](str-split-join.ts) | `split`, `join`, `indexOf`, `slice` and `trim` on CSV-like lines | 54.0 / 55.2 | 39.9 / 41.6 | **1.3x faster** |
| [str-short-scan](str-short-scan.ts) | `charCodeAt(i)` / `s[i]` scans of many short (< 512 byte) lines | 29.9 / 30.4 | 23.2 / 23.5 | **1.3x faster** |
| [num-bitwise](num-bitwise.ts) | bitwise and, or, xor and shifts (`<<`, `>>`, `>>>`) on integers, and flag tests | 20.9 / 21.4 | 16.9 / 17.4 | **1.2x faster** |
| [url-path](url-path.ts) | `new URL`, `URLSearchParams` parsing/serialization and `node:path` `join` / `resolve` / `relative` / `parse` | 142 / 145 | 117 / 121 | **1.2x faster** |
| [map-iterate](map-iterate.ts) | iterating a `Map` (`for…of` entries, `forEach`, `[...values()]`), also after deletes | 85.8 / 86.7 | 72.2 / 73.5 | **1.2x faster** |
| [str-methods](str-methods.ts) | `startsWith` / `endsWith` / `includes`, case conversion, `padStart`, `repeat` and `replaceAll` with a string | 64.9 / 65.8 | 55.9 / 56.5 | **1.2x faster** |
| [obj-optional-chain](obj-optional-chain.ts) | `?.` and `??` walking nullable links and optional fields | 46.5 / 47.8 | 40.5 / 41.5 | **1.2x faster** |
| [num-hash-imul](num-hash-imul.ts) | FNV-1a and murmur-style string hashing with `Math.imul`, `>>> 0` and `charCodeAt` | 69.3 / 70.4 | 60.0 / 61.6 | **1.1x faster** |
| [set-ops](set-ops.ts) | `Set<number>` `add` / `has` / `delete` on a 16,384-entry set | 36.2 / 36.5 | 31.6 / 32.6 | **1.1x faster** |
| [num-mod-int](num-mod-int.ts) | `%` on integer operands (hash buckets, cycling indexes) | 60.6 / 60.8 | 53.6 / 54.6 | **1.1x faster** |
| [obj-record-dict](obj-record-dict.ts) | a `Record<string, number>` object literal used as a dictionary (`rec[k] ?? 0`, `k in rec`, `Object.keys`) | 78.5 / 81.3 | 74.9 / 77.5 | **1.0x faster** |
| [regex-replace-fn](regex-replace-fn.ts) | `replace` with a callback, `matchAll` with groups and `split` on a regex | 67.8 / 68.9 | 65.3 / 65.7 | **1.0x faster** |
| [num-to-string](num-to-string.ts) | number/string conversion: `String(n)`, `toFixed`, `Number(str)`, `parseInt` | 95.8 / 97.6 | 92.3 / 93.5 | **1.0x faster** |
| [arr-sort-objects](arr-sort-objects.ts) | `Array.prototype.sort` on typed objects with a multi-key comparator | 62.0 / 63.2 | 59.5 / 61.1 | **1.0x faster** |
| [obj-clone](obj-clone.ts) | `structuredClone` of nested objects, arrays, `Map`, `Set`, `Date` and `Uint8Array` | 99.4 / 99.9 | 97.0 / 99.1 | **1.0x faster** |
| [str-concat](str-concat.ts) | growing ~20 KB strings with `s += x` and `s = s + …` (each pass starts empty) | 10.0 / 10.1 | 9.3 / 10.1 | **1.0x faster** |
| [arr-push-index](arr-push-index.ts) | `push`, indexed reads/writes and `length` on number arrays | 51.5 / 52.2 | 49.2 / 52.9 | 1.0x slower |
| [obj-assign-merge](obj-assign-merge.ts) | `Object.assign`, `Object.fromEntries`, `Object.freeze` and `{ ...a, ...b }` merges of small config objects | 54.5 / 55.8 | 55.9 / 57.3 | 1.0x slower |
| [str-template](str-template.ts) | template literals mixing strings, integers, floats and booleans | 50.4 / 50.7 | 50.3 / 52.1 | 1.0x slower |
| [map-weak](map-weak.ts) | `WeakMap` and `WeakSet` `set` / `get` / `has` / `add` on object instances | 44.7 / 44.9 | 44.7 / 46.3 | 1.0x slower |
| [map-string-keys](map-string-keys.ts) | `Map<string, number>` `set` / `get` / `has` word counting | 88.1 / 88.5 | 91.3 / 93.2 | 1.1x slower |
| [exc-try-catch-stack](exc-try-catch-stack.ts) | `try`/`catch` with `Error` thrown across a helper call and reading `e.message` | 33.7 / 34.0 | 35.5 / 36.0 | 1.1x slower |
| [str-switch-compare](str-switch-compare.ts) | `switch` over string values and `===` / `<` string comparisons (keyword lookup) | 86.7 / 90.5 | 96.6 / 97.3 | 1.1x slower |
| [async-als](async-als.ts) | `node:async_hooks` `AsyncLocalStorage` `run` and `getStore` across sync and `async` / `await` calls | 50.2 / 50.8 | 52.4 / 55.5 | 1.1x slower |
| [str-locale-compare](str-locale-compare.ts) | `localeCompare` and a reused `Intl.Collator` sorting words, plus `normalize('NFC')` on accented text | 57.8 / 59.8 | 68.8 / 70.5 | 1.2x slower |
| [bigint-arith](bigint-arith.ts) | `bigint` `+`, `*`, `%` and shifts (Fibonacci mod a prime, modular exponentiation) | 70.5 / 71.7 | 81.3 / 84.6 | 1.2x slower |
| [arr-slice-concat](arr-slice-concat.ts) | `slice`, `splice`, `concat`, `[...a, ...b]`, `includes` and `indexOf` on arrays | 108 / 109 | 128 / 129 | 1.2x slower |
| [set-algebra](set-algebra.ts) | `Set<string>` `add` / `has` and ES2025 set operations (`union`, `intersection`, `difference`, `symmetricDifference`, `isSubsetOf`) | 33.3 / 33.6 | 39.5 / 40.5 | 1.2x slower |
| [num-mod-var](num-mod-var.ts) | `%` on integer operands with runtime-variable divisors | 68.9 / 69.5 | 82.5 / 83.9 | 1.2x slower |
| [map-number-keys](map-number-keys.ts) | `Map<number, T>` lookups by integer id and memoization | 107 / 107 | 127 / 131 | 1.2x slower |
| [stream-pipe](stream-pipe.ts) | `node:stream` `Readable` → `Transform` → `Writable` and `stream/web` `ReadableStream` / `TransformStream` throughput | 37.5 / 38.3 | 45.5 / 47.0 | 1.2x slower |
| [any-record-view](any-record-view.ts) | viewing an `any` object as `Record<string, any>` and reading keys through it | 5.4 / 6.3 | 7.7 / 7.8 | 1.2x slower |
| [str-char-scan](str-char-scan.ts) | lexer-style scan of a large string with `charCodeAt` and `str[i]` | 76.7 / 76.8 | 94.7 / 95.2 | 1.2x slower |
| [async-promise-all](async-promise-all.ts) | `Promise.all` fan-out, `new Promise` + `.then` chains and `queueMicrotask` (the general async path) | 61.3 / 63.0 | 76.8 / 78.2 | 1.2x slower |
| [exc-try-catch](exc-try-catch.ts) | `try`/`catch`/`finally` in a hot loop where one call in 1,024 throws | 23.2 / 23.6 | 30.1 / 30.8 | 1.3x slower |
| [events-emit](events-emit.ts) | `EventEmitter` `emit` to listeners taking 0, 1 and 2 arguments | 68.4 / 70.0 | 93.1 / 94.5 | 1.3x slower |
| [json-any](json-any.ts) | `JSON.parse` into `any` and walking the result, `JSON.stringify` of objects built as `any` | 65.8 / 68.1 | 91.3 / 93.1 | 1.4x slower |
| [buf-encode](buf-encode.ts) | `Buffer` integer reads and writes, `hex` / `base64` / `utf8` conversion, `Buffer.concat`, `Uint8Array` `toHex` / `fromBase64` and `TextEncoder` / `TextDecoder` | 79.3 / 80.0 | 107 / 110 | 1.4x slower |
| [str-concat-plus](str-concat-plus.ts) | growing strings with `s = s + x` (not `+=`), each pass starting empty | 27.9 / 28.8 | 39.4 / 39.9 | 1.4x slower |
| [map-delete](map-delete.ts) | `Map<string, number>` insert/delete churn (an LRU-style sliding window) | 28.5 / 30.3 | 38.2 / 42.0 | 1.4x slower |
| [map-object-keys](map-object-keys.ts) | `Map<object, number>` `set` / `get` / `has` / `delete` using object-identity keys | 46.2 / 48.2 | 67.1 / 68.6 | 1.4x slower |
| [wasm-call](wasm-call.ts) | calls from TypeScript into WebAssembly exports (i32 / f64 arithmetic, memory loads) and reads of the exported memory | 38.4 / 38.6 | 53.8 / 55.3 | 1.4x slower |
| [zlib-compress](zlib-compress.ts) | `node:zlib` `gzipSync` / `gunzipSync`, `brotliCompressSync` / `brotliDecompressSync` and `zstdCompressSync` / `zstdDecompressSync` | 158 / 159 | 230 / 233 | 1.5x slower |
| [class-accessors](class-accessors.ts) | getters and setters, static fields and `super.m()` calls on class instances | 9.6 / 9.7 | 13.8 / 14.3 | 1.5x slower |
| [fn-recursion-tree](fn-recursion-tree.ts) | building and walking binary trees (recursion plus allocation) | 99.8 / 103 | 150 / 152 | 1.5x slower |
| [regex-site](regex-site.ts) | `/g` regex literals evaluated inside a hot function, and `.index` on long input | 67.0 / 68.0 | 95.7 / 102 | 1.5x slower |
| [typed-dataview](typed-dataview.ts) | `DataView` little- and big-endian integer and float reads and writes over an `ArrayBuffer` | 26.8 / 27.0 | 41.2 / 42.0 | 1.6x slower |
| [str-unicode](str-unicode.ts) | `length`, `charCodeAt`, `codePointAt` and `slice` on non-ASCII text (UTF-16 indexes) | 66.3 / 68.5 | 109 / 109 | 1.6x slower |
| [intl-format](intl-format.ts) | `Intl.NumberFormat`, `Intl.DateTimeFormat` and `Intl.Collator` formatting and comparison | 51.4 / 51.8 | 81.5 / 83.0 | 1.6x slower |
| [union-typeof](union-typeof.ts) | `typeof`, `instanceof` and `Array.isArray` narrowing of a five-way union (string, number, boolean, class, array) | 48.6 / 49.5 | 79.2 / 80.1 | 1.6x slower |
| [arr-push-local](arr-push-local.ts) | building many short arrays with `push` inside functions (locals and fields of new objects) | 138 / 139 | 218 / 227 | 1.6x slower |
| [regex-exec](regex-exec.ts) | regex `test`, `exec` with groups and global `replace` over log lines | 64.1 / 64.5 | 109 / 110 | 1.7x slower |
| [json-roundtrip](json-roundtrip.ts) | `JSON.stringify` and `JSON.parse` of an array of nested objects | 37.8 / 38.2 | 63.5 / 65.3 | 1.7x slower |
| [regex-backtrack](regex-backtrack.ts) | backtracking RegExp (lookahead, lookbehind, backreferences) `test`, `exec` and `replace` | 60.5 / 61.4 | 112 / 114 | 1.9x slower |
| [sqlite-query](sqlite-query.ts) | `node:sqlite` `DatabaseSync(':memory:')` prepared bulk inserts and indexed `SELECT` queries | 38.3 / 39.0 | 77.0 / 78.3 | 2.0x slower |
| [class-private-fields](class-private-fields.ts) | `#private` fields and methods, `static #` counters and `#x in obj` brand checks on class instances | 45.0 / 45.4 | 93.2 / 94.4 | 2.1x slower |
| [any-polymorphic](any-polymorphic.ts) | polymorphic and megamorphic property reads and writes on `any` objects across 6 shapes | 71.9 / 73.0 | 150 / 154 | 2.1x slower |
| [any-dynamic](any-dynamic.ts) | property reads and writes on `any` objects (nested objects, arrays) | 51.6 / 52.3 | 119 / 122 | 2.3x slower |

<!-- perf-results:end -->

### Why some probes are still slower than Node.js

- **Object size and memory latency** ([any-dynamic](any-dynamic.ts),
  [any-polymorphic](any-polymorphic.ts), [any-record-view](any-record-view.ts),
  [fn-recursion-tree](fn-recursion-tree.ts)): a dynamic object is a 136-byte
  `TnMap` plus its values slice, where V8 packs small objects into 16–40 bytes
  with compressed pointers. Walking 10,000 objects or a depth-16 binary tree then
  waits on cache misses. The profiles show most samples on the load of the next
  object.
- **Float64 numbers where V8 keeps small integers** ([class-private-fields](class-private-fields.ts),
  [exc-try-catch](exc-try-catch.ts), [class-accessors](class-accessors.ts)): a
  `number` field or accumulator is a Go `float64`, so `(x + y) & mask` converts to an
  int32 and back each time. Fields only their class writes (`#count`) and locals
  whose every write is an int32 are kept as Go `int32`s, but a field also written
  with any other number (`this.#step = step`) stays a float.
- **Libraries doing the work** ([sqlite-query](sqlite-query.ts),
  [zlib-compress](zlib-compress.ts), [intl-format](intl-format.ts),
  [regex-backtrack](regex-backtrack.ts), [regex-exec](regex-exec.ts)): most of the
  time is spent in SQLite (compiled to WebAssembly and run by a Go interpreter), the Go
  compressors, the CLDR formatting tables and TypeNative's backtracking regex VM,
  not in generated code.
- **Garbage collection of many short-lived objects** ([arr-push-local](arr-push-local.ts),
  [json-any](json-any.ts), [arr-slice-concat](arr-slice-concat.ts)): V8's young
  generation frees them almost for free, while Go's collector marks the live heap
  for each cycle. A higher `GOGC` changed little on the reference machine.

## Example benchmarks

End-to-end benchmarks across all 14 standalone apps in [examples/](../examples/). Every benchmark builds the example with TypeNative and runs the unmodified TypeScript source under Node.js vs the compiled native binary on the same machine.

Last run 2026-12-04: Windows_NT 10.0.26300, AMD Ryzen 5 7600 6-Core Processor (12 threads), Node v26.13.0, go1.27.4 windows/amd64, TypeNative 0.8.0. All timings are complete spawn-to-exit process wall times unless noted otherwise (medians). The mongodb-driver rows were re-run on 2026-12-05, after the async and dynamic-conversion runtime changes.

| Example | Workload | Node.js | TypeNative | TypeNative vs Node |
| --- | --- | ---: | ---: | :--- |
| [angular-templates](../examples/angular-templates/) | Built-in template compile (30 runs) | 224.13 ms | 41.67 ms | **5.4x faster** |
| | 9 KB / 16 KB / 32 KB / 65 KB templates (5 runs each) | 259.00 / 279.69 / 323.03 / 399.76 ms | 66.33 / 88.85 / 134.50 / 239.76 ms | **3.9x / 3.1x / 2.4x / 1.7x faster** |
| [desktop-notes](../examples/desktop-notes/) | Spawn until `GET /` answers 200 (10 runs) | 101.65 ms | 54.71 ms | **1.9x faster** |
| | Resident memory after 20 notes + save (10 runs) | 71.5 MiB | 10.8 MiB | **6.6x less memory** |
| [dupe-finder](../examples/dupe-finder/) | Scan + SHA-256 hash + report (2,000 files, 243.5 MiB, 10 runs) | 700.71 ms | 224.33 ms | **3.1x faster** |
| [fibonacci](../examples/fibonacci/) | `fib(35)` in-program compute (15 runs) | 67.76 ms | 32.20 ms | **2.1x faster** |
| | `fib(35)` wall time incl. startup (15 runs) | 119.19 ms | 38.91 ms | **3.1x faster** |
| [hello-world](../examples/hello-world/) | Process startup (30 runs) | 46.85 ms | 5.17 ms | **9.1x faster** |
| [json-server](../examples/json-server/) | `GET /todos` (20,000 req, concurrency 16) | 51,334 req/s | 83,549 req/s | **1.6x faster** |
| | `POST /todos` (10,000 req, concurrency 16) | 57,713 req/s | 95,157 req/s | **1.6x faster** |
| [mandelbrot-png](../examples/mandelbrot-png/) | 1920x1080 render + PNG encode + write (10 runs) | 513.34 ms | 465.89 ms | **1.1x faster** |
| [marked-cli](../examples/marked-cli/) | `marked < README.md` (3.5 KB, 30 runs) | 114.70 ms | 13.67 ms | **8.4x faster** |
| | `marked < generated.md` (10.0 MB, 5 runs) | 637.42 ms (15.69 MB/s) | 607.63 ms (16.46 MB/s) | **1.0x faster** |
| [mongodb-driver](../examples/mongodb-driver/) | Cold CLI `ping` (live TCP `OP_MSG`, 20 runs) | 168.21 ms | 34.02 ms | **4.9x faster** |
| | End-to-end CLI `crud` (10 ops/run, 20 runs) | 173.26 ms | 39.92 ms | **4.3x faster** |
| | Warm `OP_MSG` throughput (`bench-wire 500`, 5 runs) | 406.86 ms (4,916/s) | 755.85 ms (2,646/s) | 1.9x slower |
| | BSON serialize + deserialize (`bson-bench 5000`, 5 runs) | 190.44 ms (26,255/s) | 159.26 ms (31,395/s) | **1.2x faster** |
| [openai-chat](../examples/openai-chat/) | One-shot SSE streaming CLI against local server (30 runs) | 784.62 ms | 701.79 ms | **1.1x faster** |
| [react-compiler](../examples/react-compiler/) | Built-in demo compile (30 runs) | 387.30 ms | 107.56 ms | **3.6x faster** |
| | 9 KB / 17 KB / 32 KB / 64 KB JSX (5 runs each) | 778.59 / 841.94 / 974.86 / 1,158.91 ms | 312.03 / 379.95 / 473.00 / 707.74 ms | **2.5x / 2.2x / 2.1x / 1.6x faster** |
| [todo-cli](../examples/todo-cli/) | `todo list` (30 runs) | 54.25 ms | 5.06 ms | **10.7x faster** |
| | `todo add` (30 runs) | 52.54 ms | 5.88 ms | **8.9x faster** |
| [tsc](../examples/tsc/) | Full upstream TypeScript 6.0.3 compiler (6 workloads) | see case study below | see case study below | **10.45x faster** startup; 2.02x–2.55x slower cold checks |
| [yaml-cli](../examples/yaml-cli/) | `yaml --json < docker-compose.yml` (1.4 KB, 30 runs) | 131.22 ms | 10.03 ms | **13.1x faster** |
| | `yaml --json < manifests.yaml` (10.0 MB, 5 runs) | 1,162.51 ms (8.60 MB/s) | 1,019.56 ms (9.81 MB/s) | **1.1x faster** |

## Whole-program case study: `tsc` in Node.js vs TypeNative `tsc` vs TypeScript 7 (`tsgo`)

Micro-benchmarks above isolate single hot paths. For an apples-to-apples whole-program comparison at scale, [examples/tsc/](../examples/tsc/) compiles the full unmodified upstream TypeScript 6.0.3 compiler (81 files, ~178K lines) into a single native Go binary with 23/23 byte-for-byte parity against Node.js. Below is how the same 6 workloads from [examples/tsc/bench.mjs](../examples/tsc/bench.mjs) compare across three runtimes on the same machine:

- **`tsc` in Node.js:** upstream TypeScript `6.0.3` pre-compiled ESM bundle running on Node.js v26.13.0.
- **TypeNative `tsc`:** the exact same TypeScript `6.0.3` source transpiled automatically to Go by TypeNative 0.8.0 (`47.3 MB` default build, zero compiler logic rewritten).
- **TypeScript 7 in Go (`tsgo`):** `@typescript/native-preview` `7.0.0-dev.20260707.2` (`tsgo.exe`, `23.4 MB`), Microsoft's hand-written, multi-threaded Go port of TypeScript, invoked directly (without Node's CLI wrapper).

Last run 2026-12-04 (all three runtimes interleaved in one session): Windows_NT 10.0.26300, AMD Ryzen 5 7600 6-Core Processor (12 threads), Node v26.13.0, go1.27.4 windows/amd64, TypeNative 0.8.0. All timings are complete spawn-to-exit process wall times (min / median); every run exited `0`.

| Workload | Node.js `tsc` 6.0.3 (min / median) | TypeNative `tsc` 6.0.3 (min / median) | Go `tsgo` 7.0 (min / median) | TypeNative vs Node | TypeNative vs `tsgo` | `tsgo` vs Node |
| --- | ---: | ---: | ---: | :--- | :--- | :--- |
| Cold CLI startup (`tsc --version`, 15 runs) | 138.0 / 140.3 ms | 12.1 / 13.4 ms | 8.9 / 9.6 ms | **10.45x faster** | 1.39x slower | **14.54x faster** |
| Single-file strict compile (`.js` + `.d.ts` + `.js.map`, 5 runs) | 647.9 / 648.0 ms | 1,292.9 / 1,311.6 ms | 167.5 / 169.9 ms | 2.02x slower | 7.72x slower | **3.81x faster** |
| Medium project cold build (22 files, 5 runs) | 759.9 / 767.0 ms | 1,585.1 / 1,587.6 ms | 189.7 / 190.3 ms | 2.07x slower | 8.34x slower | **4.03x faster** |
| Medium project incremental warm no-op (5 runs) | 327.5 / 331.0 ms | 344.6 / 345.6 ms | 40.2 / 40.8 ms | 1.04x slower | 8.48x slower | **8.12x faster** |
| Medium project incremental 1-file edit rebuild (5 runs) | 367.6 / 371.1 ms | 360.7 / 367.5 ms | 43.3 / 44.5 ms | **1.01x faster** | 8.25x slower | **8.33x faster** |
| Large project (`tsc --noEmit` on TypeNative `src/`, ~149K LOC, 3 runs) | 2,868.1 / 2,873.1 ms | 7,311.7 / 7,334.1 ms | 443.1 / 444.0 ms | 2.55x slower | 16.52x slower | **6.47x faster** |

### Why the gap looks like this

- **Startup:** Both Go binaries avoid V8 initialization and parsing ~10 MB of compiler JS, so TypeNative `tsc` starts **10.45x faster** than Node.js and within **3.8 ms** of `tsgo` (`13.4 ms` vs `9.6 ms`).
- **Dynamic ASTs and structural types:** Upstream `tsc` 6.0.3 relies heavily on JS's dynamic object model — open AST `Node` shapes with 300+ discriminated-union variants, expando properties (`pos`, `end`, `parent`, `flowNode`), and ad-hoc object literals. V8 optimizes those reads with hidden classes and inline caches; automatic transpilation to Go must preserve full JS semantics via dynamic lookups (`TnGetRefIC` / `TnGetPeekIC`), structural conversions (`TnConvertDynamic`), and `interface{}` boxing (see [any-dynamic](any-dynamic.ts) and [union-switch](union-switch.ts) above). With erased-generic array specialization, shape-transition store ICs, and a megamorphic stub cache with negative-hit caching, TypeNative `tsc` type-checks TypeNative's own `src/` (79 files, ~149K lines) in **7.33 s** vs **2.87 s** on Node.js (`2.55x`, down from `3.94x` on 2026-12-02 and `17.2x` before that).
- **Single-threaded JS vs hand-written parallel Go:** `tsc` 6.0.3 (under both Node.js and TypeNative) is strictly single-threaded, whereas `tsgo` was rewritten from scratch in idiomatic Go with compact typed structs, arena-friendly allocations, and multi-core goroutine parallelism across parsing, binding, and checking — achieving **3.8x–8.3x** over Node.js on project builds and **6.5x** on TypeNative's own `src/`.
- **Takeaway:** TypeNative delivers a zero-dependency native binary with 100% byte-for-byte `tsc` 6.0.3 compatibility and native CLI startup directly from unmodified TypeScript source, while `tsgo` shows the performance ceiling of a dedicated, multi-threaded Go rewrite that leaves JS's dynamic runtime semantics behind.
