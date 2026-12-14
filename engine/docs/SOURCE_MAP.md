# Source provenance / Stage 85 packaging changes

Upstream archive: PhyDB_Stage84_Safety_Hardened_Kernel.zip, root phydb_stage78. All frozen math and reference storage are from this archive.

| Release location | Original |
|---|---|
| include/core83.h, storage83.h | pg83 same filenames |
| include/core84.h | pg84/core84.h |
| core/core84.cpp, core/shape.h, storage/publish_sized.cpp | pg84/core84.cpp split into pure and storage publication bridge; shared span/shape predicate factored to inline header, private includes rewritten |
| executor/small/* | pg79 same filenames |
| executor/component/* | pg81 same filenames |
| optimizer/* | pg80 same filenames, frozen static model |
| storage/storage84.cpp | pg84/storage84.cpp (include paths only) |
| tests/stress84.cpp | pg84/stress84.cpp (include paths only) |
| tests/test83.py | test83.py, now reads PHYDB_STORAGE_LIB environment path |
| tests/test83_edges.py, test83_export.py, test84.py | same filenames |
| docs/POSTGRESQL_ADAPTER.md | pg83/POSTGRESQL_ADAPTER.md historical contract; superseded by root integration guide |
| benchmarks/archived/* | historical records, copied unchanged |

New: CMake build, pure C ABI smoke, deterministic format-83 fixture and test, release documentation and fresh validation logs. No intentional mathematical or persisted format change. Existing p83/p84 symbols kept; CMake project version and shared library SONAME 1 are release packaging identifiers, not database format version. Legacy exploratory implementation remains in historical archive only. The release does not include all historical Python experiments or raw measurement inputs. Do not compile every historical C++ file together.
