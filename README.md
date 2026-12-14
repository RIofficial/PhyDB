<p align="center"><img src="studio/assets/studio.png" alt="PhyDB" width="84"></p>

# PhyDB 1.0

PhyDB computes constrained physical configurations and stores evidence that lets a reader verify a past result against a trusted version root. The desktop client includes a SQL editor, a physical model workbench and an evidence browser.

[中文快速上手](studio/doc/快速上手.md) · [用户手册](studio/doc/用户手册.md) · [日本語](studio/doc/日本語ガイド.md) · [Experiments](https://github.com/RIofficial/PhyDB-Experiments)

| Component | Source | What it does |
| --- | --- | --- |
| Studio | [studio](studio) | Desktop client for Windows and Linux, with English, Chinese and Japanese interfaces |
| Server | [engine/postgresql](engine/postgresql) | Installs the solver and transactional evidence extensions on PostgreSQL 18.7 |
| Community | [studio/distribution](studio/distribution) | Packages Studio and a managed local server together |
| Native core | [engine](engine) | C++17 solver, certificate verifier, C ABI and a separate reference storage backend |

The product version is **1.0.0**. SQL extension versions are **phydb 1.1** and **phydb_evidence 1.15**. Version 83 identifies the evidence format.

## Try the desktop client

Use Node.js 22.13 or newer with npm. Run these commands in a graphical session.

```sh
cd studio
npm ci
npm test
npm run build
npm start
```

Press **F1** and start the offline exercise to inspect a model without a server. Online publication and history verification require a running server with both extensions. For bundled deployments see the [packaging guide](studio/CONTRIBUTING.md) and [local server instructions](studio/README.md). The Windows local server runs under WSL 2. Connecting to an existing instance requires only Studio.

## Build the engine

Use Linux x86-64 with CMake, GCC or Clang, SQLite, OpenSSL and zlib development headers, Python 3, NumPy and cryptography. From the top of this checkout run

```sh
cmake -S engine -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j4
ctest --test-dir build --output-on-failure
cmake --install build --prefix "$PWD/install-core"
```

Use a dedicated, user-owned PostgreSQL 18.7 installation with PGXS. Set `PG_CONFIG` to its absolute `bin/pg_config` path. The following commands install files into that installation.

```sh
for ext in engine/postgresql engine/postgresql/evidence; do
  make -C "$ext" PG_CONFIG="${PG_CONFIG:?set PG_CONFIG}" PHYDB_CORE_PREFIX="$PWD/install-core"
  make -C "$ext" install PG_CONFIG="$PG_CONFIG" PHYDB_CORE_PREFIX="$PWD/install-core"
done
```

In a fresh database, run as its extension administrator

```sql
CREATE EXTENSION phydb;
CREATE EXTENSION phydb_evidence VERSION '1.15';
SELECT extname, extversion FROM pg_extension WHERE extname LIKE 'phydb%';
```

The evidence version is explicit because the control file retains an earlier default for compatibility. For a managed Community installation, let the [initializer](studio/distribution/initialize.sql) provision a new database and role instead of running both setup paths.

## Verification and scope

Read the [format specification](engine/docs/FORMAT83.md), [ABI](engine/docs/ABI.md) and [security model](engine/SECURITY.md) before integrating. Keep trusted roots and signing keys outside the database. The test key and deterministic fixtures are for tests only. This research release contains source code and build recipes. It excludes database instances, credentials, installation archives and raw measurements.

## License

Original PhyDB code is available under the [Apache License 2.0](LICENSE). Third-party components retain their own licenses. See [NOTICE](NOTICE).
