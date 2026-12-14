# PhyDB 1.0 / Stage 85 — freeze record

2026-12-09. Research-core freeze, not a PostgreSQL server release.

Changes: split pure core from SQLite reference backend; keep existing p83/p84 C ABI and storage format 83; package only needed native sources, fixed optional learned model, tests and selected evidence. New CMake build, C-language smoke, immutable format-83 fixture, source map and integration guide. No new math algorithms. No new external baseline or end-to-end PostgreSQL speedup claim.

Acceptance performed on packaged source tree:
- Release full CMake build and CTest: 7/7 groups pass (pure C ABI, native stress, test83, test83_edges, test83_export, test84, golden_reference).
- Pure-only build and CTest: 1/1 pass. ldd confirms no SQLite/OpenSSL/zlib dynamic dependency. Installed core independently linked and called by C smoke program.
- Clang ASan/UBSan debug build with leak detection: 2/2 native groups pass; 2400 exhaustive queries, 28800 mutations, 87 equivalent accepted, zero wrong objective accepted, 4000 malformed models, 4800 length mismatches, 1938 small buffers, 120 durable commits.
- Full regression: 540 exhaustive small-domain calls, 1080 malformed proofs rejected, 256 verified batch queries, 64 historical queries, 6 process crashes, 12 two-writer races, separate 1024-variable and 65-entry batch tests. System regression: 192 commits, 576 verified results, 48 four-writer races and 144 stale rejects, 24 reader/GC/reopen tests, 10 retained-corruption rejects and external earliest-pin check.
- Golden fixture: 3 versions × 2 compression settings, 9 result checks per setting, 1 anchor-retention check per setting; canonical object hashes independently recomputed with hashlib. Roots equal for raw/compressed Merkle with same deterministic packets and layout. Initial fixture comparison failed due to Python tuples vs JSON lists; normalized restriction lists and reran all 7 groups successfully. No expected roots or proof contents modified to force a pass.

These repeat deterministic test seeds from prior stages and are release regressions, not independent new experiments. Timings from tests are not benchmark claims. See benchmarks/release-validation logs. No production-readiness claim; PostgreSQL integration, query cancellation, peak memory/resource quotas, external trusted-root publication, TSan, power loss, long soak and external database baseline remain outstanding. The transfer helper stays internal to reference storage and requires pure extraction for PostgreSQL. AI optional/off by default. The historical archive contains exploratory algorithms and measured-data scripts absent from the clean release. Formal release licensing remains to be decided by the research owner.
