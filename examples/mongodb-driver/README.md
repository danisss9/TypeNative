# MongoDB Driver CLI

The official MongoDB Node.js driver, natively. [vendor/mongodb/](vendor/mongodb/)
holds `mongodb` 7.9.1's upstream TypeScript source (132 files, Apache-2.0) and
[vendor/bson/](vendor/bson/) holds `bson` 7.3.4 (32 files, Apache-2.0).
[main.ts](main.ts) compiles all 164 vendored modules—SDAM topology discovery,
CMAP connection pooling, OP_MSG / OP_QUERY wire protocol framing, BSON/EJSON
serialization and deserialization, cursor iteration, and CRUD/aggregation
operations—into a single dependency-free native executable.

## Usage

```sh
mongodb-driver ping <uri>                             # Connect and run { ping: 1 }
mongodb-driver crud <uri> [db] [collection]           # Insert, find, sort, update, aggregate, count, delete
mongodb-driver insert <uri> <db> <collection> <json>  # Insert a JSON or Extended JSON document
mongodb-driver query <uri> <db> <collection> [json]   # Query documents and print Extended JSON
mongodb-driver bench-wire <uri> [ops=500]             # Pooled OP_MSG CRUD round-trips (4 * ops commands)
mongodb-driver bson-roundtrip                         # Verify BSON & EJSON round-trip across BSON types
mongodb-driver bson-bench [docs=5000]                 # Serialize and deserialize N nested BSON documents
mongodb-driver --help                                 # Show usage
```

Point `<uri>` at any MongoDB server (for example `mongodb://127.0.0.1:27017`),
or use the bundled self-contained local OP_MSG/OP_QUERY wire-protocol mock
server ([mock/server.mjs](mock/server.mjs)) with no external MongoDB
installation required:

```sh
# Terminal 1: start the local wire-protocol mock server
node mock/server.mjs 27017

# Terminal 2: run commands against it
./dist/mongodb-driver ping "mongodb://127.0.0.1:27017/?directConnection=true"
./dist/mongodb-driver crud "mongodb://127.0.0.1:27017/?directConnection=true"
```

## Run it

With Node.js (the vendored sources use TypeScript enums and parameter
properties, so `run-node.mjs` compiles the patched vendor tree to `.cache/node`
once and reuses it):

```sh
node run-node.mjs bson-roundtrip
node run-node.mjs ping "mongodb://127.0.0.1:27017/?directConnection=true"
```

With TypeNative:

```sh
npx typenative --source main.ts --output dist/mongodb-driver
./dist/mongodb-driver bson-roundtrip
```

From a checkout of this repository:

```sh
node bin/cli.js --source examples/mongodb-driver/main.ts --output dist/mongodb-driver
```

`main.ts` compiles cleanly with full TypeScript typechecking enabled (checked
in CI as `example-mongodb-driver` via `npm run conformance`). See
[VENDOR.md](VENDOR.md) for the exact pinned upstream versions, import rewrites,
and minimal documented patches.

## Parity with Node.js

[parity.mjs](parity.mjs) compiles `main.ts` to a native binary, starts the
in-process TCP OP_MSG/OP_QUERY mock server, and runs 13 end-to-end test cases
under both Node.js and the compiled binary—checking `stdout`, `stderr`, and
exit codes byte for byte:

- CLI help (`--help`) and error exit paths (unknown command, missing URI)
- `bson-roundtrip` across all core BSON/EJSON types (`ObjectId`, `Int32`,
  `Double`, `Long`, `Decimal128`, `Timestamp`, `Binary`, `Date`, `BSONRegExp`,
  `MinKey`, `MaxKey`, `Code`, `DBRef`, nested arrays/documents, UTF-8)
- `bson-bench 500` deterministic byte counts and checksums
- Live TCP OP_MSG `ping`, full `crud` lifecycle (`drop`, `insertOne`,
  `insertMany`, `findOne`, sorted `find().toArray()`, `updateOne` with `$set`
  and `$inc`, `aggregate` `$match` + `$group`, `countDocuments`, `deleteOne`),
  `insert` with Extended JSON (`$oid`/`$date`), filtered/unfiltered/empty
  `query`, and `bench-wire 50`

All 13 cases match byte for byte:

```sh
node parity.mjs
```

## Benchmark

Reproduce with `node bench.mjs [cliRuns=20] [warmRuns=5] [wireOps=500] [bsonDocs=5000]`.
The harness builds both runtimes from the exact same patched vendor tree,
starts the local TCP OP_MSG mock server, alternates Node.js and TypeNative
runs, and fails immediately if any output ever differs:

- **(a) Cold-start CLI `ping`:** spawn process → TCP handshake (`isMaster` /
  `hello`) → `{ ping: 1 }` → graceful `client.close()` → exit.
- **(b) End-to-end CLI `crud`:** spawn process → full 10-operation CRUD and
  aggregation lifecycle → EJSON output → exit.
- **(c) Warm OP_MSG throughput `bench-wire 500`:** one connected `MongoClient`
  running 500 iterations of `insertOne` + `findOne` + `updateOne` + `deleteOne`
  (2,000 sequential OP_MSG round-trips per run).
- **(d) BSON CPU throughput `bson-bench 5000`:** pure in-memory `BSON.serialize`
  + `BSON.deserialize` of 5,000 nested documents (1.73 MB of BSON per run).

**Environment:** Windows 11 Pro, AMD Ryzen 5 7600 (6 cores, 12 threads),
Node.js v26.13.0, Go 1.27.4, TypeNative 0.8.0, default (non-`--release`) build.
Binary size: **27.71 MB** (compiled in 6.6 s).

### (a) Cold-start CLI: `ping` (20 runs, live TCP OP_MSG)

| Runtime    | min       | median    | mean      | max       |
| ---------- | --------- | --------- | --------- | --------- |
| Node.js    | 150.45 ms | 153.86 ms | 153.95 ms | 161.83 ms |
| TypeNative |  28.61 ms |  30.20 ms |  30.29 ms |  32.19 ms |

**TypeNative is 5.09x faster** (30.20 ms vs 153.86 ms median).

### (b) End-to-end CLI: `crud` (20 runs, 10 OP_MSG ops/run)

| Runtime    | min       | median    | mean      | max       |
| ---------- | --------- | --------- | --------- | --------- |
| Node.js    | 156.93 ms | 159.09 ms | 159.28 ms | 161.93 ms |
| TypeNative |  35.96 ms |  37.11 ms |  37.08 ms |  39.18 ms |

**TypeNative is 4.29x faster** (37.11 ms vs 159.09 ms median).

### (c) BSON serialize + deserialize: `bson-bench 5000` (1.73 MB/run, 5 runs)

| Runtime    | min       | median    | mean      | max       | Throughput   |
| ---------- | --------- | --------- | --------- | --------- | ------------ |
| Node.js    | 172.56 ms | 173.35 ms | 173.44 ms | 174.07 ms | 28,843 doc/s |
| TypeNative | 154.01 ms | 155.19 ms | 156.45 ms | 160.92 ms | 32,219 doc/s |

**TypeNative is 1.12x faster** (32,219 vs 28,843 docs/s median).

### (d) Warm OP_MSG throughput: `bench-wire 500` (2,000 commands/run, 5 runs)

| Runtime    | min       | median    | mean      | max       | Throughput  |
| ---------- | --------- | --------- | --------- | --------- | ----------- |
| Node.js    | 351.72 ms | 358.61 ms | 357.00 ms | 363.26 ms | 5,577 cmd/s |
| TypeNative | 781.01 ms | 788.29 ms | 788.66 ms | 795.20 ms | 2,537 cmd/s |

**TypeNative runs at 0.45x Node's warm throughput** (2,537 vs 5,577 cmds/s).

### Interpreting the numbers

- **CLI startup & short-lived jobs (4.3x–5.1x faster):** Node.js spends ~150 ms
  loading, parsing, and JIT-initializing the 164-module driver graph on every
  invocation, whereas the native binary has the entire driver compiled ahead of
  time. On Windows, ~20–25 ms of TypeNative's 30.2 ms cold `ping` is spent
  inside `os.release()` (which spawns `cmd /c ver` once during handshake client
  metadata construction), leaving under ~10 ms for startup and the TCP
  handshake + `ping` itself.
- **CPU-bound BSON (1.12x faster):** Pure BSON serialization and
  deserialization across 5,000 nested documents runs slightly faster natively
  than V8 even on a sustained 1.73 MB batch.
- **Long-lived warm OP_MSG loop (0.45x):** Inside a hot sequential loop of
  2,000 wire commands, the driver allocates a fresh `onData` async generator,
  `readMany` async generator, `TimeoutContext`, and dynamic `Document` option
  bags on every command. V8's inline caches and single-threaded microtask queue
  stay faster on that per-command dynamic dispatch and goroutine handoff
  overhead.

## Compiler & runtime work unlocked

Compiling and running the real MongoDB driver end to end surfaced a set of
general TypeNative transpiler and Node runtime improvements (all in
TypeNative itself, not example hacks):

- Symbol-keyed class members (`get [sym]()`, `[sym]()`, `[sym] =`, `static [sym]`)
  across modules, including `Symbol.for(...)` and exported `unique symbol` keys.
- Type-alias resolution in `interface X extends TypeAlias` chains (e.g.
  `TopologyOptions extends BSONSerializeOptions, ServerOptions` where
  `ServerOptions` is an `Omit<...> & ...` intersection).
- Constructor-with-statics types (`{ new (...): T; make(...): T }`),
  polymorphic `new this(...)` in static methods, and `this` binding in
  `TnCallMember`.
- Two-argument `Promise.prototype.then(onFulfilled, onRejected)`, channel
  conversions across `Promise<T>` boundaries, `return expr` inside `try`/`catch`
  in `async` functions, and `TnAwait` inside `async function*` generators.
- Concrete subclass copying of inherited `async` methods and computed
  `[Symbol.iterator]` / `[Symbol.asyncIterator]` generator methods, plus
  typed-nil handling in `??=` and nilable Go interface checks in optional
  method calls (`abortListener?.[kDispose]()`).
- Dynamic dispatch coverage for `EventEmitter`, `Stream`/`Socket`, `[]byte`,
  `Date`, and getter properties in `in` / `TnHas`, plus cycle guards in
  runtime struct conversion planning (`tnConvPlan`).
