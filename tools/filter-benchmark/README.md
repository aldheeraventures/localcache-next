# Filter compatibility benchmark

This optional developer tool measures filter-list parsing and rule-compilation behavior. It can help contributors compare parser coverage, processing time and memory use with a reference parser.

## Requirements

- Node.js 22.23.5+, 24.22.1+ or 26.12.1+.
- npm.
- Internet access to download the public filter data and pinned benchmark dependency.

## Run from the repository root

```sh
npm run benchmark:self-test
npm run benchmark
```

The self-test runs offline against a small fixture. The full benchmark downloads the configured public filter sources and compares parser classifications, rule-compilation outcomes, elapsed time and approximate memory use.

## Run directly from this folder

```sh
npm install --no-audit --no-fund
npm run self-test
npm run benchmark
```

The benchmark records source URLs, downloaded content digests and available HTTP metadata alongside parsing and compilation counts. It does not install rules in a browser or execute downloaded scripts, style rules or page modifications.

Benchmark results are diagnostic measurements. Successful parsing does not by itself establish that a rule can be enforced by a particular browser or extension API. Verify browser behavior independently.
