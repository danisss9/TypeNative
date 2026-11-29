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

Last run 2026-11-29: Windows_NT 10.0.26300, AMD Ryzen 5 7600 6-Core Processor, Node v26.13.0, go1.27.4 windows/amd64, TypeNative 0.7.2, 7 interleaved runs per probe.

| Probe | Measures | Node ms (min / median) | TypeNative ms (min / median) | TypeNative vs Node (median) |
| ----- | -------- | ---------------------: | ---------------------------: | :-------------------------- |
| [async-await](async-await.ts) | `await` chains of async functions that resolve immediately | 100 / 101 | 5.7 / 6.1 | **16.5x faster** |
| [fn-closures](fn-closures.ts) | creating closures over mutable state and calling them indirectly | 141 / 143 | 18.5 / 19.5 | **7.3x faster** |
| [gen-for-of](gen-for-of.ts) | sync generators (a method, `*[Symbol.iterator]()`, `yield*`) consumed by `for…of` | 52.2 / 52.7 | 11.8 / 12.2 | **4.3x faster** |
| [arr-hof](arr-hof.ts) | `map` / `filter` / `reduce` / `some` chains with closure callbacks | 89.7 / 91.8 | 28.4 / 29.1 | **3.2x faster** |
| [arr-for-of](arr-for-of.ts) | `for…of`, `forEach`, `find` / `findIndex` and `entries()` over arrays of objects | 55.7 / 56.8 | 17.7 / 18.3 | **3.1x faster** |
| [obj-keys-entries](obj-keys-entries.ts) | `Object.keys` / `values` / `entries` and `for…in` over typed objects and class instances | 76.1 / 76.4 | 27.3 / 28.0 | **2.7x faster** |
| [iter-helpers](iter-helpers.ts) | ES2025 iterator helpers (`filter` / `map` / `take` / `drop` / `reduce` / `toArray`) on generators and `Iterator.from(array)` | 67.0 / 67.6 | 24.5 / 25.2 | **2.7x faster** |
| [date-format](date-format.ts) | `new Date(ms)`, UTC getters, `toISOString` and `Date.parse` (timestamps in log lines) | 84.5 / 85.2 | 32.6 / 33.1 | **2.6x faster** |
| [temporal-arith](temporal-arith.ts) | `Temporal.PlainDateTime` and `Temporal.Instant` parsing, `add`, `until` and comparisons | 38.9 / 40.4 | 20.4 / 20.9 | **1.9x faster** |
| [crypto-hash-cipher](crypto-hash-cipher.ts) | `node:crypto` `createHash('sha256')`, `createHmac` and AES-256-GCM `createCipheriv` / `createDecipheriv` | 69.3 / 72.4 | 36.0 / 37.6 | **1.9x faster** |
| [str-split-join](str-split-join.ts) | `split`, `join`, `indexOf`, `slice` and `trim` on CSV-like lines | 56.5 / 58.7 | 40.6 / 41.2 | **1.4x faster** |
| [url-path](url-path.ts) | `new URL`, `URLSearchParams` parsing/serialization and `node:path` `join` / `resolve` / `relative` / `parse` | 146 / 150 | 121 / 123 | **1.2x faster** |
| [str-short-scan](str-short-scan.ts) | `charCodeAt(i)` / `s[i]` scans of many short (< 512 byte) lines | 30.6 / 31.5 | 24.5 / 26.1 | **1.2x faster** |
| [arr-push-index](arr-push-index.ts) | `push`, indexed reads/writes and `length` on number arrays | 52.2 / 53.3 | 45.9 / 46.7 | **1.1x faster** |
| [fn-rest-spread](fn-rest-spread.ts) | rest parameters, spread arguments `f(...args)`, default parameters and `.call` / `.apply` / `.bind` | 74.9 / 76.8 | 72.5 / 73.4 | **1.0x faster** |
| [num-to-string](num-to-string.ts) | number/string conversion: `String(n)`, `toFixed`, `Number(str)`, `parseInt` | 99.4 / 102 | 98.9 / 100 | **1.0x faster** |
| [async-als](async-als.ts) | `node:async_hooks` `AsyncLocalStorage` `run` and `getStore` across sync and `async` / `await` calls | 51.6 / 53.1 | 53.1 / 54.5 | 1.0x slower |
| [regex-replace-fn](regex-replace-fn.ts) | `replace` with a callback, `matchAll` with groups and `split` on a regex | 72.7 / 73.5 | 80.6 / 81.5 | 1.1x slower |
| [str-switch-compare](str-switch-compare.ts) | `switch` over string values and `===` / `<` string comparisons (keyword lookup) | 93.6 / 97.0 | 103 / 108 | 1.1x slower |
| [async-promise-all](async-promise-all.ts) | `Promise.all` fan-out, `new Promise` + `.then` chains and `queueMicrotask` (the general async path) | 63.6 / 65.2 | 73.9 / 76.2 | 1.2x slower |
| [arr-slice-concat](arr-slice-concat.ts) | `slice`, `splice`, `concat`, `[...a, ...b]`, `includes` and `indexOf` on arrays | 112 / 114 | 131 / 134 | 1.2x slower |
| [obj-record-dict](obj-record-dict.ts) | a `Record<string, number>` object literal used as a dictionary (`rec[k] ?? 0`, `k in rec`, `Object.keys`) | 81.1 / 89.3 | 104 / 105 | 1.2x slower |
| [obj-clone](obj-clone.ts) | `structuredClone` of nested objects, arrays, `Map`, `Set`, `Date` and `Uint8Array` | 101 / 103 | 123 / 125 | 1.2x slower |
| [str-char-scan](str-char-scan.ts) | lexer-style scan of a large string with `charCodeAt` and `str[i]` | 78.6 / 79.4 | 99.9 / 102 | 1.3x slower |
| [buf-encode](buf-encode.ts) | `Buffer` integer reads and writes, `hex` / `base64` / `utf8` conversion, `Buffer.concat`, `Uint8Array` `toHex` / `fromBase64` and `TextEncoder` / `TextDecoder` | 83.2 / 84.7 | 110 / 112 | 1.3x slower |
| [map-string-keys](map-string-keys.ts) | `Map<string, number>` `set` / `get` / `has` word counting | 91.6 / 92.5 | 121 / 123 | 1.3x slower |
| [exc-throw-rare](exc-throw-rare.ts) | `try`/`catch`/`finally` in a hot loop where nothing throws | 195 / 197 | 275 / 281 | 1.4x slower |
| [zlib-compress](zlib-compress.ts) | `node:zlib` `gzipSync` / `gunzipSync`, `brotliCompressSync` / `brotliDecompressSync` and `zstdCompressSync` / `zstdDecompressSync` | 169 / 172 | 243 / 246 | 1.4x slower |
| [fn-recursion-tree](fn-recursion-tree.ts) | building and walking binary trees (recursion plus allocation) | 103 / 105 | 150 / 153 | 1.5x slower |
| [num-hash-imul](num-hash-imul.ts) | FNV-1a and murmur-style string hashing with `Math.imul`, `>>> 0` and `charCodeAt` | 71.5 / 73.3 | 108 / 111 | 1.5x slower |
| [map-weak](map-weak.ts) | `WeakMap` and `WeakSet` `set` / `get` / `has` / `add` on object instances | 47.4 / 48.2 | 73.4 / 74.2 | 1.5x slower |
| [any-record-view](any-record-view.ts) | viewing an `any` object as `Record<string, any>` and reading keys through it | 5.6 / 5.9 | 9.2 / 9.3 | 1.6x slower |
| [map-number-keys](map-number-keys.ts) | `Map<number, T>` lookups by integer id and memoization | 110 / 112 | 177 / 178 | 1.6x slower |
| [str-template](str-template.ts) | template literals mixing strings, integers, floats and booleans | 53.9 / 57.8 | 88.7 / 92.2 | 1.6x slower |
| [stream-pipe](stream-pipe.ts) | `node:stream` `Readable` → `Transform` → `Writable` and `stream/web` `ReadableStream` / `TransformStream` throughput | 40.0 / 41.3 | 67.8 / 68.6 | 1.7x slower |
| [wasm-call](wasm-call.ts) | calls from TypeScript into WebAssembly exports (i32 / f64 arithmetic, memory loads) and reads of the exported memory | 39.7 / 40.6 | 67.3 / 68.4 | 1.7x slower |
| [str-unicode](str-unicode.ts) | `length`, `charCodeAt`, `codePointAt` and `slice` on non-ASCII text (UTF-16 indexes) | 71.9 / 74.1 | 115 / 125 | 1.7x slower |
| [class-dispatch](class-dispatch.ts) | virtual method calls through an abstract base class and an interface | 68.3 / 70.4 | 127 / 129 | 1.8x slower |
| [regex-exec](regex-exec.ts) | regex `test`, `exec` with groups and global `replace` over log lines | 64.5 / 66.3 | 121 / 122 | 1.8x slower |
| [json-roundtrip](json-roundtrip.ts) | `JSON.stringify` and `JSON.parse` of an array of nested objects | 38.2 / 39.3 | 78.3 / 78.7 | 2.0x slower |
| [str-methods](str-methods.ts) | `startsWith` / `endsWith` / `includes`, case conversion, `padStart`, `repeat` and `replaceAll` with a string | 67.8 / 68.4 | 135 / 138 | 2.0x slower |
| [union-switch](union-switch.ts) | evaluating an expression tree of a discriminated union with `switch (e.kind)` | 124 / 128 | 211 / 261 | 2.0x slower |
| [num-arith-loop](num-arith-loop.ts) | tight float64 loop with `%`, `*` and `Math.floor` | 74.9 / 76.0 | 161 / 165 | 2.2x slower |
| [sqlite-query](sqlite-query.ts) | `node:sqlite` `DatabaseSync(':memory:')` prepared bulk inserts and indexed `SELECT` queries | 41.1 / 43.1 | 95.4 / 99.0 | 2.3x slower |
| [gen-async](gen-async.ts) | `async function*` generators consumed with `for await…of` | 52.9 / 54.4 | 123 / 126 | 2.3x slower |
| [map-iterate](map-iterate.ts) | iterating a `Map` (`for…of` entries, `forEach`, `[...values()]`), also after deletes | 89.0 / 90.1 | 201 / 209 | 2.3x slower |
| [union-typeof](union-typeof.ts) | `typeof`, `instanceof` and `Array.isArray` narrowing of a five-way union (string, number, boolean, class, array) | 50.1 / 50.7 | 117 / 119 | 2.3x slower |
| [arr-push-local](arr-push-local.ts) | building many short arrays with `push` inside functions (locals and fields of new objects) | 143 / 145 | 344 / 348 | 2.4x slower |
| [num-mod-int](num-mod-int.ts) | `%` on integer operands (hash buckets, cycling indexes) | 61.3 / 62.0 | 148 / 151 | 2.4x slower |
| [gen-next](gen-next.ts) | generators driven by hand (`.next()`), spread `[...gen()]` and stored in a variable before `for…of` | 44.6 / 45.1 | 110 / 111 | 2.5x slower |
| [set-ops](set-ops.ts) | `Set<number>` `add` / `has` / `delete` on a 16,384-entry set | 38.2 / 38.8 | 93.5 / 95.5 | 2.5x slower |
| [str-concat](str-concat.ts) | growing ~20 KB strings with `s += x` and `s = s + …` (each pass starts empty) | 10.7 / 10.9 | 24.9 / 27.4 | 2.5x slower |
| [regex-site](regex-site.ts) | `/g` regex literals evaluated inside a hot function, and `.index` on long input | 69.5 / 70.4 | 177 / 179 | 2.5x slower |
| [json-any](json-any.ts) | `JSON.parse` into `any` and walking the result, `JSON.stringify` of objects built as `any` | 66.4 / 68.3 | 185 / 186 | 2.7x slower |
| [map-object-keys](map-object-keys.ts) | `Map<object, number>` `set` / `get` / `has` / `delete` using object-identity keys | 51.2 / 53.2 | 143 / 145 | 2.7x slower |
| [intl-format](intl-format.ts) | `Intl.NumberFormat`, `Intl.DateTimeFormat` and `Intl.Collator` formatting and comparison | 53.1 / 53.9 | 146 / 147 | 2.7x slower |
| [arr-sort](arr-sort.ts) | `sort` of numbers with a comparator and of strings in default order | 112 / 123 | 337 / 339 | 2.8x slower |
| [exc-try-catch](exc-try-catch.ts) | `try`/`catch`/`finally` in a hot loop where one call in 1,024 throws | 23.9 / 24.1 | 68.1 / 69.3 | 2.9x slower |
| [typed-array](typed-array.ts) | `Float64Array` / `Int32Array` / `Uint8Array` indexed loops, `subarray`, `set` and `fill` | 61.6 / 62.2 | 175 / 181 | 2.9x slower |
| [obj-alloc](obj-alloc.ts) | allocating many short-lived object literals and class instances | 64.5 / 66.5 | 190 / 194 | 2.9x slower |
| [bigint-arith](bigint-arith.ts) | `bigint` `+`, `*`, `%` and shifts (Fibonacci mod a prime, modular exponentiation) | 71.8 / 73.1 | 214 / 220 | 3.0x slower |
| [map-delete](map-delete.ts) | `Map<string, number>` insert/delete churn (an LRU-style sliding window) | 32.8 / 33.7 | 100 / 102 | 3.0x slower |
| [obj-spread-destructure](obj-spread-destructure.ts) | object spread `{ ...p, x }`, destructuring with defaults, and array-destructuring swaps | 51.2 / 52.2 | 158 / 159 | 3.0x slower |
| [events-emit](events-emit.ts) | `EventEmitter` `emit` to listeners taking 0, 1 and 2 arguments | 70.3 / 72.7 | 221 / 227 | 3.1x slower |
| [class-accessors](class-accessors.ts) | getters and setters, static fields and `super.m()` calls on class instances | 9.6 / 9.9 | 31.1 / 32.0 | 3.2x slower |
| [set-algebra](set-algebra.ts) | `Set<string>` `add` / `has` and ES2025 set operations (`union`, `intersection`, `difference`, `symmetricDifference`, `isSubsetOf`) | 34.7 / 34.9 | 113 / 113 | 3.2x slower |
| [obj-optional-chain](obj-optional-chain.ts) | `?.` and `??` walking nullable links and optional fields | 49.4 / 50.7 | 160 / 165 | 3.2x slower |
| [str-concat-plus](str-concat-plus.ts) | growing strings with `s = s + x` (not `+=`), each pass starting empty | 29.1 / 30.5 | 98.7 / 102 | 3.3x slower |
| [typed-dataview](typed-dataview.ts) | `DataView` little- and big-endian integer and float reads and writes over an `ArrayBuffer` | 28.0 / 28.4 | 94.4 / 95.6 | 3.4x slower |
| [num-bitwise](num-bitwise.ts) | bitwise and, or, xor and shifts (`<<`, `>>`, `>>>`) on integers, and flag tests | 21.5 / 21.7 | 70.9 / 73.5 | 3.4x slower |
| [regex-backtrack](regex-backtrack.ts) | backtracking RegExp (lookahead, lookbehind, backreferences) `test`, `exec` and `replace` | 61.9 / 62.3 | 229 / 232 | 3.7x slower |
| [any-dynamic](any-dynamic.ts) | property reads and writes on `any` objects (nested objects, arrays) | 51.5 / 52.4 | 201 / 202 | 3.9x slower |

<!-- perf-results:end -->

## Whole-program case study: `tsc` in Node.js vs TypeNative `tsc` vs TypeScript 7 (`tsgo`)

Micro-benchmarks above isolate single hot paths. For an apples-to-apples whole-program comparison at scale, [examples/tsc/](../examples/tsc/) compiles the full unmodified upstream TypeScript 6.0.3 compiler (81 files, ~178K lines) into a single native Go binary with 23/23 byte-for-byte parity against Node.js. Below is how the same 6 workloads from [examples/tsc/bench.mjs](../examples/tsc/bench.mjs) compare across three runtimes on the same machine:

- **`tsc` in Node.js:** upstream TypeScript `6.0.3` pre-compiled ESM bundle running on Node.js v26.13.0.
- **TypeNative `tsc`:** the exact same TypeScript `6.0.3` source transpiled automatically to Go by TypeNative 0.7.2 (`46.0 MB` default build, zero compiler logic rewritten).
- **TypeScript 7 in Go (`tsgo`):** `@typescript/native-preview` `7.0.0-dev.20260707.2` (`tsgo.exe`, `23.4 MB`), Microsoft's hand-written, multi-threaded Go port of TypeScript, invoked directly (without Node's CLI wrapper).

Last run 2026-11-29 (Node.js and TypeNative `tsc`; `tsgo` reference measured on the same machine): Windows_NT 10.0.26300, AMD Ryzen 5 7600 6-Core Processor (12 threads), Node v26.13.0, go1.27.4 windows/amd64, TypeNative 0.7.2. All timings are complete spawn-to-exit process wall times (min / median); every run exited `0`.

| Workload | Node.js `tsc` 6.0.3 (min / median) | TypeNative `tsc` 6.0.3 (min / median) | Go `tsgo` 7.0 (min / median) | TypeNative vs Node | TypeNative vs `tsgo` | `tsgo` vs Node |
| --- | ---: | ---: | ---: | :--- | :--- | :--- |
| Cold CLI startup (`tsc --version`, 15 runs) | 177.9 / 180.6 ms | 14.7 / 15.3 ms | 10.3 / 10.5 ms | **11.8x faster** | 1.46x slower | **17.2x faster** |
| Single-file strict compile (`.js` + `.d.ts` + `.js.map`, 5 runs) | 775.0 / 786.3 ms | 2,256.4 / 2,268.5 ms | 199.6 / 203.7 ms | 2.88x slower | 11.1x slower | **3.86x faster** |
| Medium project cold build (22 files, 5 runs) | 886.2 / 890.9 ms | 2,606.7 / 2,616.0 ms | 224.6 / 250.4 ms | 2.94x slower | 10.4x slower | **3.56x faster** |
| Medium project incremental warm no-op (5 runs) | 399.2 / 406.0 ms | 668.8 / 674.6 ms | 52.6 / 54.2 ms | 1.66x slower | 12.4x slower | **7.49x faster** |
| Medium project incremental 1-file edit rebuild (5 runs) | 444.3 / 453.0 ms | 694.0 / 695.3 ms | 52.4 / 52.8 ms | 1.53x slower | 13.2x slower | **8.58x faster** |
| Large project (`tsc --noEmit` on TypeNative `src/`, ~49K LOC, 3 runs) | 3,047.7 / 3,076.1 ms | 13,486.3 / 13,491.7 ms | 505.3 / 529.1 ms | 4.39x slower | 25.5x slower | **5.81x faster** |

### Why the gap looks like this

- **Startup:** Both Go binaries avoid V8 initialization and parsing ~10 MB of compiler JS, so TypeNative `tsc` starts **11.8x faster** than Node.js and within **4.8 ms** of `tsgo` (`15.3 ms` vs `10.5 ms`).
- **Dynamic ASTs and structural types:** Upstream `tsc` 6.0.3 relies heavily on JS's dynamic object model — open AST `Node` shapes with 300+ discriminated-union variants, expando properties (`pos`, `end`, `parent`, `flowNode`), and ad-hoc object literals. V8 optimizes those reads with hidden classes and inline caches; automatic transpilation to Go must preserve full JS semantics via dynamic lookups (`TnGetRefIC` / `TnGetPeekIC`), structural conversions (`TnConvertDynamic`), and `interface{}` boxing (see [any-dynamic](any-dynamic.ts) and [union-switch](union-switch.ts) above). With erased-generic array specialization, shape-transition store ICs, and a megamorphic stub cache with negative-hit caching, TypeNative `tsc` type-checks TypeNative's own ~49K-line `src/transpiler.ts` in **13.5 s** vs **3.08 s** on Node.js (`4.39x`, down from `17.2x`).
- **Single-threaded JS vs hand-written parallel Go:** `tsc` 6.0.3 (under both Node.js and TypeNative) is strictly single-threaded, whereas `tsgo` was rewritten from scratch in idiomatic Go with compact typed structs, arena-friendly allocations, and multi-core goroutine parallelism across parsing, binding, and checking — achieving **3.6x–8.6x** over Node.js on project builds and **5.8x** on TypeNative's own `src/`.
- **Takeaway:** TypeNative delivers a zero-dependency native binary with 100% byte-for-byte `tsc` 6.0.3 compatibility and native CLI startup directly from unmodified TypeScript source, while `tsgo` shows the performance ceiling of a dedicated, multi-threaded Go rewrite that leaves JS's dynamic runtime semantics behind.
