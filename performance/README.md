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

Last run 2026-12-10: Windows_NT 10.0.26300, AMD Ryzen 5 7600 6-Core Processor, Node v26.13.0, go1.27.4 windows/amd64, TypeNative 0.8.1, 7 interleaved runs per probe.

| Probe | Measures | Node ms (min / median) | TypeNative ms (min / median) | TypeNative vs Node (median) |
| ----- | -------- | ---------------------: | ---------------------------: | :-------------------------- |
| [gen-async](gen-async.ts) | `async function*` generators consumed with `for await…of` | 51.5 / 52.5 | 0.0 / 0.5 | **101.1x faster** |
| [async-await](async-await.ts) | `await` chains of async functions that resolve immediately | 95.9 / 97.1 | 6.1 / 6.2 | **15.7x faster** |
| [gen-for-of](gen-for-of.ts) | sync generators (a method, `*[Symbol.iterator]()`, `yield*`) consumed by `for…of` | 50.4 / 51.1 | 3.9 / 4.1 | **12.4x faster** |
| [intl-format](intl-format.ts) | `Intl.NumberFormat`, `Intl.DateTimeFormat` and `Intl.Collator` formatting and comparison | 51.5 / 52.0 | 5.5 / 6.1 | **8.5x faster** |
| [fn-closures](fn-closures.ts) | creating closures over mutable state and calling them indirectly | 136 / 137 | 15.8 / 16.6 | **8.3x faster** |
| [obj-alloc](obj-alloc.ts) | allocating many short-lived object literals and class instances | 63.6 / 64.2 | 11.9 / 12.3 | **5.2x faster** |
| [iter-helpers](iter-helpers.ts) | ES2025 iterator helpers (`filter` / `map` / `take` / `drop` / `reduce` / `toArray`) on generators and `Iterator.from(array)` | 64.7 / 65.3 | 12.3 / 12.6 | **5.2x faster** |
| [obj-keys-entries](obj-keys-entries.ts) | `Object.keys` / `values` / `entries` and `for…in` over typed objects and class instances | 73.5 / 74.1 | 15.5 / 16.7 | **4.4x faster** |
| [async-als](async-als.ts) | `node:async_hooks` `AsyncLocalStorage` `run` and `getStore` across sync and `async` / `await` calls | 49.8 / 50.3 | 13.1 / 13.4 | **3.8x faster** |
| [arr-for-of](arr-for-of.ts) | `for…of`, `forEach`, `find` / `findIndex` and `entries()` over arrays of objects | 53.3 / 54.5 | 14.8 / 15.3 | **3.6x faster** |
| [arr-sort](arr-sort.ts) | `sort` of numbers with a comparator and of strings in default order | 113 / 114 | 37.5 / 37.7 | **3.0x faster** |
| [arr-hof](arr-hof.ts) | `map` / `filter` / `reduce` / `some` chains with closure callbacks | 84.6 / 85.9 | 28.6 / 30.2 | **2.8x faster** |
| [obj-spread-destructure](obj-spread-destructure.ts) | object spread `{ ...p, x }`, destructuring with defaults, and array-destructuring swaps | 49.8 / 50.6 | 19.1 / 19.6 | **2.6x faster** |
| [date-format](date-format.ts) | `new Date(ms)`, UTC getters, `toISOString` and `Date.parse` (timestamps in log lines) | 81.0 / 81.9 | 31.1 / 31.9 | **2.6x faster** |
| [gen-next](gen-next.ts) | generators driven by hand (`.next()`), spread `[...gen()]` and stored in a variable before `for…of` | 43.3 / 43.6 | 16.9 / 17.6 | **2.5x faster** |
| [buf-encode](buf-encode.ts) | `Buffer` integer reads and writes, `hex` / `base64` / `utf8` conversion, `Buffer.concat`, `Uint8Array` `toHex` / `fromBase64` and `TextEncoder` / `TextDecoder` | 78.6 / 80.8 | 35.8 / 36.4 | **2.2x faster** |
| [exc-try-catch](exc-try-catch.ts) | `try`/`catch`/`finally` in a hot loop where one call in 1,024 throws | 23.9 / 24.4 | 11.9 / 12.3 | **2.0x faster** |
| [typed-array](typed-array.ts) | `Float64Array` / `Int32Array` / `Uint8Array` indexed loops, `subarray`, `set` and `fill` | 58.7 / 59.0 | 29.1 / 29.9 | **2.0x faster** |
| [set-ops](set-ops.ts) | `Set<number>` `add` / `has` / `delete` on a 16,384-entry set | 36.5 / 37.1 | 18.8 / 19.5 | **1.9x faster** |
| [temporal-arith](temporal-arith.ts) | `Temporal.PlainDateTime` and `Temporal.Instant` parsing, `add`, `until` and comparisons | 35.6 / 37.6 | 19.4 / 20.4 | **1.8x faster** |
| [arr-from-fill](arr-from-fill.ts) | `Array.from({ length }, fn)`, `Array.from(iterable, fn)`, `new Array(n).fill`, `Array.of` and `at(-1)` | 74.6 / 75.0 | 39.9 / 41.6 | **1.8x faster** |
| [crypto-hash-cipher](crypto-hash-cipher.ts) | `node:crypto` `createHash('sha256')`, `createHmac` and AES-256-GCM `createCipheriv` / `createDecipheriv` | 67.9 / 68.5 | 37.0 / 38.0 | **1.8x faster** |
| [any-polymorphic](any-polymorphic.ts) | polymorphic and megamorphic property reads and writes on `any` objects across 6 shapes | 71.0 / 71.5 | 39.5 / 40.5 | **1.8x faster** |
| [zlib-compress](zlib-compress.ts) | `node:zlib` `gzipSync` / `gunzipSync`, `brotliCompressSync` / `brotliDecompressSync` and `zstdCompressSync` / `zstdDecompressSync` | 156 / 159 | 91.2 / 91.8 | **1.7x faster** |
| [exc-throw-rare](exc-throw-rare.ts) | `try`/`catch`/`finally` in a hot loop where nothing throws | 192 / 193 | 117 / 120 | **1.6x faster** |
| [str-short-scan](str-short-scan.ts) | `charCodeAt(i)` / `s[i]` scans of many short (< 512 byte) lines | 29.8 / 30.8 | 18.6 / 19.2 | **1.6x faster** |
| [arr-sort-objects](arr-sort-objects.ts) | `Array.prototype.sort` on typed objects with a multi-key comparator | 61.5 / 61.9 | 37.3 / 38.6 | **1.6x faster** |
| [str-concat-plus](str-concat-plus.ts) | growing strings with `s = s + x` (not `+=`), each pass starting empty | 27.6 / 29.3 | 18.5 / 18.8 | **1.6x faster** |
| [map-weak](map-weak.ts) | `WeakMap` and `WeakSet` `set` / `get` / `has` / `add` on object instances | 44.7 / 45.8 | 28.2 / 29.6 | **1.5x faster** |
| [class-dispatch](class-dispatch.ts) | virtual method calls through an abstract base class and an interface | 66.2 / 67.4 | 41.9 / 43.9 | **1.5x faster** |
| [map-object-keys](map-object-keys.ts) | `Map<object, number>` `set` / `get` / `has` / `delete` using object-identity keys | 49.3 / 50.0 | 32.0 / 33.8 | **1.5x faster** |
| [str-split-join](str-split-join.ts) | `split`, `join`, `indexOf`, `slice` and `trim` on CSV-like lines | 54.1 / 56.3 | 36.9 / 38.2 | **1.5x faster** |
| [obj-assign-merge](obj-assign-merge.ts) | `Object.assign`, `Object.fromEntries`, `Object.freeze` and `{ ...a, ...b }` merges of small config objects | 53.6 / 54.5 | 36.6 / 37.3 | **1.5x faster** |
| [str-template](str-template.ts) | template literals mixing strings, integers, floats and booleans | 50.5 / 51.0 | 35.4 / 36.0 | **1.4x faster** |
| [regex-site](regex-site.ts) | `/g` regex literals evaluated inside a hot function, and `.index` on long input | 66.6 / 67.2 | 46.4 / 47.7 | **1.4x faster** |
| [class-private-fields](class-private-fields.ts) | `#private` fields and methods, `static #` counters and `#x in obj` brand checks on class instances | 44.6 / 44.9 | 32.0 / 32.8 | **1.4x faster** |
| [regex-exec](regex-exec.ts) | regex `test`, `exec` with groups and global `replace` over log lines | 63.6 / 64.7 | 46.1 / 47.8 | **1.4x faster** |
| [num-arith-loop](num-arith-loop.ts) | tight float64 loop with `%`, `*` and `Math.floor` | 73.2 / 73.4 | 53.5 / 54.6 | **1.3x faster** |
| [fn-rest-spread](fn-rest-spread.ts) | rest parameters, spread arguments `f(...args)`, default parameters and `.call` / `.apply` / `.bind` | 70.8 / 71.2 | 52.4 / 53.0 | **1.3x faster** |
| [events-emit](events-emit.ts) | `EventEmitter` `emit` to listeners taking 0, 1 and 2 arguments | 67.9 / 69.3 | 51.0 / 51.6 | **1.3x faster** |
| [num-to-string](num-to-string.ts) | number/string conversion: `String(n)`, `toFixed`, `Number(str)`, `parseInt` | 97.9 / 99.7 | 74.0 / 75.0 | **1.3x faster** |
| [map-iterate](map-iterate.ts) | iterating a `Map` (`for…of` entries, `forEach`, `[...values()]`), also after deletes | 85.5 / 86.4 | 63.1 / 65.3 | **1.3x faster** |
| [str-methods](str-methods.ts) | `startsWith` / `endsWith` / `includes`, case conversion, `padStart`, `repeat` and `replaceAll` with a string | 64.8 / 65.4 | 49.2 / 50.0 | **1.3x faster** |
| [regex-replace-fn](regex-replace-fn.ts) | `replace` with a callback, `matchAll` with groups and `split` on a regex | 67.9 / 68.6 | 46.4 / 53.0 | **1.3x faster** |
| [str-char-scan](str-char-scan.ts) | lexer-style scan of a large string with `charCodeAt` and `str[i]` | 75.5 / 76.0 | 58.8 / 59.3 | **1.3x faster** |
| [num-bitwise](num-bitwise.ts) | bitwise and, or, xor and shifts (`<<`, `>>`, `>>>`) on integers, and flag tests | 20.4 / 21.6 | 16.8 / 17.1 | **1.3x faster** |
| [url-path](url-path.ts) | `new URL`, `URLSearchParams` parsing/serialization and `node:path` `join` / `resolve` / `relative` / `parse` | 140 / 142 | 109 / 113 | **1.3x faster** |
| [any-record-view](any-record-view.ts) | viewing an `any` object as `Record<string, any>` and reading keys through it | 5.5 / 5.8 | 4.4 / 4.7 | **1.3x faster** |
| [regex-backtrack](regex-backtrack.ts) | backtracking RegExp (lookahead, lookbehind, backreferences) `test`, `exec` and `replace` | 60.1 / 60.8 | 47.9 / 48.8 | **1.2x faster** |
| [async-promise-all](async-promise-all.ts) | `Promise.all` fan-out, `new Promise` + `.then` chains and `queueMicrotask` (the general async path) | 59.8 / 61.7 | 49.2 / 50.0 | **1.2x faster** |
| [num-hash-imul](num-hash-imul.ts) | FNV-1a and murmur-style string hashing with `Math.imul`, `>>> 0` and `charCodeAt` | 69.3 / 70.5 | 56.6 / 58.0 | **1.2x faster** |
| [arr-slice-concat](arr-slice-concat.ts) | `slice`, `splice`, `concat`, `[...a, ...b]`, `includes` and `indexOf` on arrays | 106 / 107 | 87.3 / 90.5 | **1.2x faster** |
| [num-mod-var](num-mod-var.ts) | `%` on integer operands with runtime-variable divisors | 68.5 / 69.3 | 58.2 / 60.0 | **1.2x faster** |
| [typed-dataview](typed-dataview.ts) | `DataView` little- and big-endian integer and float reads and writes over an `ArrayBuffer` | 27.1 / 27.7 | 23.5 / 24.0 | **1.2x faster** |
| [obj-optional-chain](obj-optional-chain.ts) | `?.` and `??` walking nullable links and optional fields | 46.1 / 47.6 | 40.0 / 41.3 | **1.2x faster** |
| [exc-try-catch-stack](exc-try-catch-stack.ts) | `try`/`catch` with `Error` thrown across a helper call and reading `e.message` | 34.2 / 34.8 | 29.1 / 30.6 | **1.1x faster** |
| [union-switch](union-switch.ts) | evaluating an expression tree of a discriminated union with `switch (e.kind)` | 87.3 / 92.4 | 61.0 / 81.7 | **1.1x faster** |
| [num-mod-int](num-mod-int.ts) | `%` on integer operands (hash buckets, cycling indexes) | 60.6 / 61.9 | 54.6 / 55.3 | **1.1x faster** |
| [map-string-keys](map-string-keys.ts) | `Map<string, number>` `set` / `get` / `has` word counting | 87.0 / 88.5 | 75.9 / 79.5 | **1.1x faster** |
| [map-number-keys](map-number-keys.ts) | `Map<number, T>` lookups by integer id and memoization | 107 / 108 | 96.5 / 99.6 | **1.1x faster** |
| [arr-push-index](arr-push-index.ts) | `push`, indexed reads/writes and `length` on number arrays | 53.6 / 54.5 | 47.8 / 50.5 | **1.1x faster** |
| [obj-record-dict](obj-record-dict.ts) | a `Record<string, number>` object literal used as a dictionary (`rec[k] ?? 0`, `k in rec`, `Object.keys`) | 80.5 / 82.8 | 76.3 / 77.4 | **1.1x faster** |
| [str-locale-compare](str-locale-compare.ts) | `localeCompare` and a reused `Intl.Collator` sorting words, plus `normalize('NFC')` on accented text | 61.1 / 61.9 | 55.8 / 58.2 | **1.1x faster** |
| [set-algebra](set-algebra.ts) | `Set<string>` `add` / `has` and ES2025 set operations (`union`, `intersection`, `difference`, `symmetricDifference`, `isSubsetOf`) | 33.1 / 33.9 | 31.5 / 32.2 | **1.1x faster** |
| [str-concat](str-concat.ts) | growing ~20 KB strings with `s += x` and `s = s + …` (each pass starts empty) | 9.9 / 10.2 | 9.1 / 9.7 | **1.1x faster** |
| [stream-pipe](stream-pipe.ts) | `node:stream` `Readable` → `Transform` → `Writable` and `stream/web` `ReadableStream` / `TransformStream` throughput | 38.2 / 38.4 | 35.7 / 36.8 | **1.0x faster** |
| [class-accessors](class-accessors.ts) | getters and setters, static fields and `super.m()` calls on class instances | 9.5 / 9.7 | 8.7 / 9.3 | **1.0x faster** |
| [json-roundtrip](json-roundtrip.ts) | `JSON.stringify` and `JSON.parse` of an array of nested objects | 36.6 / 37.4 | 33.9 / 35.9 | **1.0x faster** |
| [obj-clone](obj-clone.ts) | `structuredClone` of nested objects, arrays, `Map`, `Set`, `Date` and `Uint8Array` | 97.6 / 98.5 | 94.0 / 98.1 | **1.0x faster** |
| [str-unicode](str-unicode.ts) | `length`, `charCodeAt`, `codePointAt` and `slice` on non-ASCII text (UTF-16 indexes) | 66.7 / 70.3 | 69.3 / 71.0 | 1.0x slower |
| [bigint-arith](bigint-arith.ts) | `bigint` `+`, `*`, `%` and shifts (Fibonacci mod a prime, modular exponentiation) | 69.1 / 70.3 | 69.0 / 71.2 | 1.0x slower |
| [wasm-call](wasm-call.ts) | calls from TypeScript into WebAssembly exports (i32 / f64 arithmetic, memory loads) and reads of the exported memory | 38.3 / 38.5 | 40.3 / 40.6 | 1.1x slower |
| [str-switch-compare](str-switch-compare.ts) | `switch` over string values and `===` / `<` string comparisons (keyword lookup) | 86.8 / 89.2 | 95.6 / 97.6 | 1.1x slower |
| [map-delete](map-delete.ts) | `Map<string, number>` insert/delete churn (an LRU-style sliding window) | 30.4 / 34.8 | 29.6 / 39.0 | 1.1x slower |
| [arr-push-local](arr-push-local.ts) | building many short arrays with `push` inside functions (locals and fields of new objects) | 136 / 137 | 163 / 168 | 1.2x slower |
| [json-any](json-any.ts) | `JSON.parse` into `any` and walking the result, `JSON.stringify` of objects built as `any` | 64.3 / 66.6 | 79.2 / 83.1 | 1.2x slower |
| [fn-recursion-tree](fn-recursion-tree.ts) | building and walking binary trees (recursion plus allocation) | 98.8 / 100 | 142 / 143 | 1.4x slower |
| [union-typeof](union-typeof.ts) | `typeof`, `instanceof` and `Array.isArray` narrowing of a five-way union (string, number, boolean, class, array) | 48.3 / 48.5 | 70.9 / 74.0 | 1.5x slower |
| [any-dynamic](any-dynamic.ts) | property reads and writes on `any` objects (nested objects, arrays) | 49.6 / 51.2 | 98.8 / 100 | 2.0x slower |
| [sqlite-query](sqlite-query.ts) | `node:sqlite` `DatabaseSync(':memory:')` prepared bulk inserts and indexed `SELECT` queries | 38.2 / 38.9 | 77.1 / 78.3 | 2.0x slower |

<!-- perf-results:end -->

### Why some probes are still slower than Node.js

- **Object size and memory latency** ([any-dynamic](any-dynamic.ts),
  [fn-recursion-tree](fn-recursion-tree.ts)): a dynamic object is a `TnMap`
  plus its values slice, where V8 packs small objects into 16–40 bytes with
  compressed pointers. Walking 10,000 dynamic objects or a depth-16 binary tree
  then waits on cache misses.
- **Libraries and runtimes doing the work** ([sqlite-query](sqlite-query.ts),
  [wasm-call](wasm-call.ts)): most of the time is spent in SQLite (compiled to
  WebAssembly and run by a Go interpreter) or crossing the wazero host-to-Wasm
  boundary, not in generated code.
- **Dynamic type narrowing** ([union-typeof](union-typeof.ts)): checking
  `typeof`, `instanceof`, and `Array.isArray` across a five-way `interface{}`
  union dispatches through runtime type checks where V8 specializes polymorphic
  sites with inline caches.
- **Garbage collection of many short-lived objects** ([arr-push-local](arr-push-local.ts),
  [json-any](json-any.ts)): V8's young generation frees them almost for free,
  while Go's collector marks the live heap for each cycle. A higher `GOGC`
  changed little on the reference machine.

## Example benchmarks

End-to-end benchmarks across all 14 standalone apps in [examples/](../examples/). Every benchmark builds the example with TypeNative and runs the unmodified TypeScript source under Node.js vs the compiled native binary on the same machine.

Last run 2026-12-10: Windows_NT 10.0.26300, AMD Ryzen 5 7600 6-Core Processor (12 threads), Node v26.13.0, go1.27.4 windows/amd64, TypeNative 0.8.1. All timings are complete spawn-to-exit process wall times unless noted otherwise (medians).

| Example | Workload | Node.js | TypeNative | TypeNative vs Node |
| --- | --- | ---: | ---: | :--- |
| [angular-templates](../examples/angular-templates/) | Built-in template compile (30 runs) | 211.60 ms | 37.86 ms | **5.6x faster** |
| | 9 KB / 16 KB / 32 KB / 65 KB templates (5 runs each) | 243.02 / 263.58 / 301.25 / 373.44 ms | 60.07 / 78.41 / 123.88 / 217.37 ms | **4.0x / 3.4x / 2.4x / 1.7x faster** |
| [desktop-notes](../examples/desktop-notes/) | Spawn until `GET /` answers 200 (10 runs) | 87.14 ms | 26.33 ms | **3.3x faster** |
| | Resident memory after 20 notes + save (10 runs) | 71.6 MiB | 10.8 MiB | **6.6x less memory** |
| [dupe-finder](../examples/dupe-finder/) | Scan + SHA-256 hash + report (2,000 files, 243.5 MiB, 10 runs) | 604.32 ms | 197.35 ms | **3.1x faster** |
| [fibonacci](../examples/fibonacci/) | `fib(35)` in-program compute (15 runs) | 65.16 ms | 32.08 ms | **2.0x faster** |
| | `fib(35)` wall time incl. startup (15 runs) | 113.59 ms | 37.02 ms | **3.1x faster** |
| [hello-world](../examples/hello-world/) | Process startup (30 runs) | 45.96 ms | 4.82 ms | **9.5x faster** |
| [json-server](../examples/json-server/) | `GET /todos` (20,000 req, concurrency 16) | 56,763 req/s | 93,869 req/s | **1.7x faster** |
| | `POST /todos` (10,000 req, concurrency 16) | 62,109 req/s | 102,437 req/s | **1.6x faster** |
| [mandelbrot-png](../examples/mandelbrot-png/) | 1920x1080 render + PNG encode + write (10 runs) | 462.29 ms | 409.60 ms | **1.1x faster** |
| [marked-cli](../examples/marked-cli/) | `marked < README.md` (3.5 KB, 30 runs) | 108.18 ms | 13.45 ms | **8.0x faster** |
| | `marked < generated.md` (10.0 MB, 5 runs) | 595.47 ms (16.79 MB/s) | 586.23 ms (17.06 MB/s) | **1.0x faster** |
| [mongodb-driver](../examples/mongodb-driver/) | Cold CLI `ping` (live TCP `OP_MSG`, 20 runs) | 149.73 ms | 28.80 ms | **5.2x faster** |
| | End-to-end CLI `crud` (10 ops/run, 20 runs) | 154.36 ms | 34.51 ms | **4.5x faster** |
| | Warm `OP_MSG` throughput (`bench-wire 500`, 5 runs) | 352.47 ms (5,674/s) | 677.23 ms (2,953/s) | 1.9x slower |
| | BSON serialize + deserialize (`bson-bench 5000`, 5 runs) | 169.12 ms (29,564/s) | 143.01 ms (34,962/s) | **1.2x faster** |
| [openai-chat](../examples/openai-chat/) | One-shot SSE streaming CLI against local server (30 runs) | 774.42 ms | 702.57 ms | **1.1x faster** |
| [react-compiler](../examples/react-compiler/) | Built-in demo compile (30 runs) | 344.76 ms | 98.74 ms | **3.5x faster** |
| | 9 KB / 17 KB / 32 KB / 64 KB JSX (5 runs each) | 685.03 / 737.44 / 857.27 / 1,021.84 ms | 280.53 / 343.90 / 437.93 / 649.41 ms | **2.4x / 2.1x / 2.0x / 1.6x faster** |
| [todo-cli](../examples/todo-cli/) | `todo list` (30 runs) | 52.70 ms | 5.46 ms | **9.7x faster** |
| | `todo add` (30 runs) | 57.23 ms | 6.29 ms | **9.1x faster** |
| [tsc](../examples/tsc/) | Full upstream TypeScript 6.0.3 compiler (6 workloads) | see case study below | see case study below | **12.17x faster** startup; 1.94x–2.61x slower cold checks |
| [yaml-cli](../examples/yaml-cli/) | `yaml --json < docker-compose.yml` (1.4 KB, 30 runs) | 123.47 ms | 9.09 ms | **13.6x faster** |
| | `yaml --json < manifests.yaml` (10.0 MB, 5 runs) | 890.78 ms (11.23 MB/s) | 855.09 ms (11.70 MB/s) | **1.0x faster** |

## Whole-program case study: `tsc` in Node.js vs TypeNative `tsc` vs TypeScript 7 (`tsgo`)

Micro-benchmarks above isolate single hot paths. For an apples-to-apples whole-program comparison at scale, [examples/tsc/](../examples/tsc/) compiles the full unmodified upstream TypeScript 6.0.3 compiler (81 files, ~178K lines) into a single native Go binary with 23/23 byte-for-byte parity against Node.js. Below is how the same 6 workloads from [examples/tsc/bench.mjs](../examples/tsc/bench.mjs) compare across three runtimes on the same machine:

- **`tsc` in Node.js:** upstream TypeScript `6.0.3` pre-compiled ESM bundle running on Node.js v26.13.0.
- **TypeNative `tsc`:** the exact same TypeScript `6.0.3` source transpiled automatically to Go by TypeNative 0.8.1 (`47.9 MB` default build, zero compiler logic rewritten).
- **TypeScript 7 in Go (`tsgo`):** `@typescript/native-preview` `7.0.0-dev.20260707.2` (`tsgo.exe`, `23.4 MB`), Microsoft's hand-written, multi-threaded Go port of TypeScript, invoked directly (without Node's CLI wrapper).

Last run 2026-12-10 (all three runtimes interleaved in one session): Windows_NT 10.0.26300, AMD Ryzen 5 7600 6-Core Processor (12 threads), Node v26.13.0, go1.27.4 windows/amd64, TypeNative 0.8.1. All timings are complete spawn-to-exit process wall times (min / median); every run exited `0`.

| Workload | Node.js `tsc` 6.0.3 (min / median) | TypeNative `tsc` 6.0.3 (min / median) | Go `tsgo` 7.0 (min / median) | TypeNative vs Node | TypeNative vs `tsgo` | `tsgo` vs Node |
| --- | ---: | ---: | ---: | :--- | :--- | :--- |
| Cold CLI startup (`tsc --version`, 15 runs) | 159.3 / 162.2 ms | 12.9 / 13.3 ms | 9.1 / 9.4 ms | **12.17x faster** | 1.42x slower | **17.29x faster** |
| Single-file strict compile (`.js` + `.d.ts` + `.js.map`, 5 runs) | 679.7 / 683.7 ms | 1,306.6 / 1,328.4 ms | 165.8 / 169.9 ms | 1.94x slower | 7.82x slower | **4.02x faster** |
| Medium project cold build (22 files, 5 runs) | 786.3 / 804.0 ms | 1,605.8 / 1,610.6 ms | 185.4 / 187.8 ms | 2.00x slower | 8.58x slower | **4.28x faster** |
| Medium project incremental warm no-op (5 runs) | 359.9 / 363.3 ms | 361.0 / 365.3 ms | 38.6 / 39.1 ms | 1.01x slower | 9.34x slower | **9.29x faster** |
| Medium project incremental 1-file edit rebuild (5 runs) | 399.6 / 402.4 ms | 384.3 / 387.0 ms | 42.2 / 42.5 ms | **1.04x faster** | 9.10x slower | **9.46x faster** |
| Large project (`tsc --noEmit` on TypeNative `src/`, ~148K LOC, 3 runs) | 2,989.6 / 2,996.8 ms | 7,737.6 / 7,835.0 ms | 469.8 / 478.5 ms | 2.61x slower | 16.37x slower | **6.26x faster** |

### Why the gap looks like this

- **Startup:** Both Go binaries avoid V8 initialization and parsing ~10 MB of compiler JS, so TypeNative `tsc` starts **12.17x faster** than Node.js and within **3.9 ms** of `tsgo` (`13.3 ms` vs `9.4 ms`).
- **Dynamic ASTs and structural types:** Upstream `tsc` 6.0.3 relies heavily on JS's dynamic object model — open AST `Node` shapes with 300+ discriminated-union variants, expando properties (`pos`, `end`, `parent`, `flowNode`), and ad-hoc object literals. V8 optimizes those reads with hidden classes and inline caches; automatic transpilation to Go must preserve full JS semantics via dynamic lookups (`TnGetRefIC` / `TnGetPeekIC`), structural conversions (`TnConvertDynamic`), and `interface{}` boxing (see [any-dynamic](any-dynamic.ts) and [union-switch](union-switch.ts) above). With erased-generic array specialization, shape-transition store ICs, and a megamorphic stub cache with negative-hit caching, TypeNative `tsc` type-checks TypeNative's own `src/` (84 files, ~148K lines) in **7.84 s** vs **3.00 s** on Node.js (`2.61x`, down from `3.94x` on 2026-12-02 and `17.2x` before that).
- **Single-threaded JS vs hand-written parallel Go:** `tsc` 6.0.3 (under both Node.js and TypeNative) is strictly single-threaded, whereas `tsgo` was rewritten from scratch in idiomatic Go with compact typed structs, arena-friendly allocations, and multi-core goroutine parallelism across parsing, binding, and checking — achieving **4.0x–9.5x** over Node.js on project builds and **6.3x** on TypeNative's own `src/`.
- **Takeaway:** TypeNative delivers a zero-dependency native binary with 100% byte-for-byte `tsc` 6.0.3 compatibility and native CLI startup directly from unmodified TypeScript source, while `tsgo` shows the performance ceiling of a dedicated, multi-threaded Go rewrite that leaves JS's dynamic runtime semantics behind.
