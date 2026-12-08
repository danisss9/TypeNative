# Architecture & Self-Hosting

This document describes how TypeNative compiles TypeScript to native executables, how the self-hosted native compiler works, and how the repository is organized.

## Compilation Pipeline

```text
main.ts ──► Type-check ──► Parse (normalized JSON AST) ──► transpileToNative() ──► dist/*.go + go.mod ──► go build ──► native binary
```

1. **Type-check (`src/typecheck.ts`)**
   - Shared across both runtimes via `createTypeChecker(ts, resolveLibDir?)`.
   - **Node CLI (`src/cli.ts`):** Injects the `typescript` npm package and checks against the nearest `tsconfig.json` (or TypeNative's defaults: `lib: []` + `types/`).
   - **Self-hosted binary (`src/native/main.ts`):** Injects the embedded vendored TypeScript 6.0.3 compiler (`vendor/typescript/` via `src/native/ts-vendor.ts`) directly in-process, resolving standard `lib.*.d.ts` files from `$TS_LIB_DIR`, `native/lib/`, or `node_modules/typescript/lib/`.
   - Any type error prints `file.ts:line:col: error TSxxxx: ...` and exits with code `1`.

2. **Parse (`src/parse-ast.ts`)**
   - Shared across both runtimes via `createAstParser(ts, getCachedSourceFile?)`.
   - Converts TypeScript `SourceFile`s (reusing files already parsed during type-checking when compatible) into the normalized `{ kind: "Xxx", line, column, ... }` AST consumed by `src/transpiler.ts`, using only standalone compiler APIs (`createSourceFile`, `getTokenPosOfNode`, `getLineAndCharacterOfPosition`, `idText`).

3. **Transpile (`src/transpiler.ts`)**
   - `transpileToNative(code, options)` walks the normalized AST and lowers it to Go, resolving relative imports, npm packages, `node:*` built-ins (`src/node/`), and `go:*` bridges (`src/go/`).
   - Emits `/*line file.ts:line:col*/` directives so Go compiler errors and runtime stack traces map back to your `.ts` lines.
   - Returns `TranspileResult`:
     ```ts
     export type TranspileResult = {
       main: string;
       files: Map<string, string>;
       diagnostics: TranspileDiagnostic[];
       embeds: string[];
     };
     ```
   - Unsupported syntax produces a diagnostic and stops the build before invoking Go.

4. **Build & Offline Vendoring (`src/index.ts`)**
   - `run(opts)` writes `dist/code.go` (plus one `.go` file per imported module), `dist/go.mod`, any `//go:embed` files, and optional `tn_sea.go` (`--sea-config`) or CPU profile hooks (`--profile`).
   - Internal pure-Go modules needed by built-in `node:*` APIs (such as `ncruces/go-sqlite3` for `node:sqlite`, Brotli for `node:zlib`, `fsnotify` for `fs.watch`, `wazero` for WebAssembly/WASI, `purego` for `node:ffi`, `golang.org/x/net` for `node:http2`, and `golang.org/x/text` for `Intl`) are copied from `govendor/` (or `GOROOT`) into `dist/tnvendor` and wired via `replace` directives in `dist/go.mod` so built-in builds stay **100% offline** with **no cgo**. User-installed Go libraries (`--install-lib`) are merged from `.typenative/go/go.mod` and `go.sum` using Go's module cache.
   - Invokes `go build -C dist` (with `GOOS`/`GOARCH` for `--target`, `-trimpath -ldflags="-s -w"` for `--release`, `-H=windowsgui` for `--gui`, `-cover -covermode=atomic` for `--cover`).
   - Executes the binary (`--script`) or copies it to `--output`.

## Repository Layout

| Path | Role |
| --- | --- |
| `src/cli.ts` | Node.js CLI entry point (handles `inquirer` interactive prompts, imports `typescript`, and delegates to `src/index.ts`). |
| `src/native/` | Self-hosted native CLI entry point (`main.ts`, `ts-vendor.ts`, `tsconfig.json`) embedding `vendor/typescript/` in-process. |
| `src/parse-ast.ts` | Shared transpilable AST normalizer (`createAstParser`) used by both Node and native CLIs. |
| `src/typecheck.ts` | Shared transpilable TypeScript program checker (`createTypeChecker`, `resolveTsLibDir`) used by both Node and native CLIs. |
| `src/index.ts` | Core compiler orchestration (`run`, `createProject`, `parseCliArgs`, `usage`, `checkGo`). |
| `src/transpiler.ts` | AST-to-Go transpiler (`transpileToNative`) and core JS runtime helpers. |
| `src/regex_vm.ts` | Backtracking regex VM for JS features RE2 does not support (lookahead, lookbehind, backreferences). |
| `src/node/` | `node:*` module implementations and `registry.ts` (maps JS/Node APIs to Go helpers). |
| `src/go/` | `go:*` bridge (`bridge.ts`, `convert.ts`, `libs.ts`, `metadata.ts`, `overrides.ts`, `stdlib.generated.ts`). |
| `golibgen/` | Pure-stdlib Go binding generator shared by `typenative --install-lib` and `scripts/gostd/` to emit `.d.ts` declarations and bridge metadata from `go/types`. |
| `vendor/typescript/` | Unmodified Apache-2.0 TypeScript 6.0.3 compiler sources shared by `native/typenative` and `examples/tsc/`. |
| `types/` | Ambient `.d.ts` contract (`typenative.d.ts`, `typenative-npm.d.ts`, `typenative-go.d.ts`). |
| `govendor/` | Offline vendored pure-Go third-party modules (managed by `scripts/vendor-go.mjs`). |
| `conformance/` | Runnable TypeScript probes backing [conformance.md](../conformance.md). |
| `performance/` | Micro-benchmark probes backing [performance/README.md](../performance/README.md). |
| `examples/` | Full dual-runtime example apps and benchmarks. |
| `scripts/` | Build, conformance, bootstrap, performance, and codegen scripts. |

## Self-Hosted Native Compiler

TypeNative compiles itself. `src/native/main.ts` (linking `src/index.ts`, `src/transpiler.ts`, `src/parse-ast.ts`, `src/typecheck.ts`, `src/node/*`, `src/go/*`, and the vendored TypeScript 6.0.3 compiler in `vendor/typescript/`) transpiles to Go and builds into a single standalone `typenative` binary that needs no Node.js and no external parser process at runtime, and emits identical Go to the npm CLI.

### Building the native compiler

```sh
npm run build           # Compile TypeScript -> bin/
npm run build:native    # Builds native/typenative and copies native/lib/lib.*.d.ts
```

Run it directly:

```sh
./native/typenative --source app.ts --script
```

Standard library declarations (`lib.*.d.ts`) are discovered automatically from `$TS_LIB_DIR`, `<execDir>/lib/`, `<execDir>/`, `<execDir>/../lib/`, `<execDir>/../node_modules/typescript/lib/`, or `<cwd>/node_modules/typescript/lib/`.

### Verifying parity and bootstrap fixpoint

```sh
npm run bootstrap:check                       # Verifies native/typenative reproduces its own Go and matches type-checking
node scripts/conformance.mjs --native         # Runs conformance suite through native/typenative
node scripts/conformance-parallel.mjs --native
```

### The Transpilability Rule

Because the compiler self-hosts, `src/index.ts`, `src/transpiler.ts`, `src/parse-ast.ts`, `src/typecheck.ts`, `src/prompt.ts`, `src/native/*`, `src/node/*`, and `src/go/*` must remain transpilable by TypeNative itself. Node-only dependencies (such as `inquirer` and the `typescript` npm package import) live strictly in `src/cli.ts` and are injected via `RunOptions`.

## Testing & Performance

- **Conformance suite:** `npm test` (or `npm run conformance:parallel`) type-checks, transpiles, builds, and executes every probe in `conformance/` plus builds all `examples/*/main.ts`. Filter with `node scripts/conformance.mjs <substring>`.
- **Go type-check:** `npm run check:go-types` validates `lib-go-*` probes against `types/typenative-go.d.ts`.
- **Third-party Go libraries:** `npm run test:go-libs` (and `node scripts/test-go-libs.mjs --native`) tests `--install-lib` end-to-end across pure-Go modules, transitive API types, subpackage expansion, `govendor/` coexistence, sync/restore, and cgo rejection.
- **Performance suite:** `npm run perf` runs interleaved Node.js vs. TypeNative micro-benchmarks in `performance/` and verifies matching checksums. See [performance/README.md](../performance/README.md) for profiling tips.
