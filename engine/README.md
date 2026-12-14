# PhyDB 1.0 — frozen research core (Stage 85)

**Status:** reproducible native research prototype, not a production database or a completed PostgreSQL fork. Stage 84's hardened algorithms and format 83 are frozen. Stage 85 changes packaging, source linkage, documentation and acceptance tests, not mathematical semantics. No new performance claims are made from regression runtimes.

## Start here

- `POSTGRESQL_INTEGRATION.md` — ordered, test-gated PostgreSQL integration plan.
- `ARCHITECTURE.md`, `THEORY.md`, `SECURITY.md` — scope and invariants.
- `docs/ABI.md`, `docs/FORMAT83.md` — authoritative interface and wire/object format descriptions; implementation and fixed fixture resolve ambiguities.
- `tests/fixtures/format83.json` — deterministic costs, bounds, expected results, version roots and canonical objects.

## Build (tested on Linux x86-64)

Requirements: CMake ≥3.16, a C++17 compiler with `__int128` (GCC/Clang), C compiler. Reference backend additionally requires SQLite3, OpenSSL with Ed25519 support, and zlib development libraries. Python 3 + NumPy + cryptography are required for Python regression tests.

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j4
ctest --test-dir build --output-on-failure
```

Pure computation (the recommended target for PostgreSQL):

```sh
cmake -S . -B build-core -DPHYDB_STORAGE=OFF -DCMAKE_BUILD_TYPE=Release
cmake --build build-core -j4
ctest --test-dir build-core --output-on-failure
cmake --install build-core --prefix "$PWD/install-core"
```

`libphydb_core.so` requires no SQLite, OpenSSL or zlib. `libphydb_storage.so` is the SQLite-based reference backend, linking the pure core. The storage-only functions declared in `core84.h` are available only in the latter. Use `-DPHYDB_PYTHON_TESTS=OFF` if Python test dependencies are unavailable; this reduces coverage. Linux is the validated platform; do not assume MSVC or Windows compatibility.

Sanitizer suite:

```sh
cmake -S . -B build-san -DCMAKE_C_COMPILER=clang -DCMAKE_CXX_COMPILER=clang++ -DPHYDB_SANITIZE=ON -DPHYDB_PYTHON_TESTS=OFF -DCMAKE_BUILD_TYPE=Debug
cmake --build build-san -j4
ASAN_OPTIONS=detect_leaks=1:quarantine_size_mb=16 UBSAN_OPTIONS=halt_on_error=1 ctest --test-dir build-san -V
```

No production secrets are included. The deterministic Ed25519 key in the test harness is a TEST KEY ONLY. Do not deploy it. PhyDB sources are distributed under the Apache License 2.0. Third-party libraries are linked, not bundled. Review provenance/licensing before redistribution.

## Evidence and reproducibility

The frozen fixture lives in [tests/fixtures/format83.json](tests/fixtures/format83.json).
See [SOURCE_MAP](docs/SOURCE_MAP.md) for the original implementation names.
The [experiment repository](https://github.com/RIofficial/PhyDB-Experiments)
contains the evaluation drivers. Historical logs and measurement archives are excluded.
