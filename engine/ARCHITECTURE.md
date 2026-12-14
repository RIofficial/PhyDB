# Frozen architecture

Three research layers (contribution candidates, not verified novelty claims):

1. **Physical-Native Query Algebra:** finite ordered physical label domains; unary envelope costs; hard bounded differences; nonnegative weighted L1 coupling; exact constrained minimization. Stage 1.0 consumes preconstructed finite labels/costs, not arbitrary SQL relations or continuous PHY observations.
2. **Persistent Physical Evidence Architecture:** canonical objects, SHA-256, compressed copy-on-write cost trees, immutable model, query bundles, direct self-contained anchor dependency, signed retention checkpoints. Logical roots independent of compression, not of arbitrary choice of witness/proof/layout.
3. **Verifiable Physical Execution:** exact component decomposition, bounded tree distance transform, threshold flow/cut fallback, optional small implicit search and optional learned selection, checked cost-shift transfer, independent-by-algorithm verification. Tree verifier recomputes Bellman recursion via range minima. Flow/implicit checkers share some primitive routines with solvers. No SNARK or proof of raw measurement authenticity.

```
PostgreSQL SQL + planner (to be implemented by integration agent)
           | actual lengths, finite label/cost model
           v
libphydb_core -- sized p84_solve/check, legacy result header
           | component DP / graph cut / optional bounded implicit / optional ML
           v
verified self-contained packet
           |
PostgreSQL evidence relations (to be implemented)  <-- reference: libphydb_storage
           | verified anchors, Merkle COW, batch CAS, retained catalog, checkpoint
           v
PostgreSQL native WAL / MVCC / recovery
```

The pure compute ABI deliberately does not open files, own transactions, or use SQLite. The reference storage has single immutable model per database, single writer transaction at a time, one handle per thread, and atomic global + up to 64 restrictions. Reference backend solves while holding the write transaction. Do not claim this is already a PostgreSQL storage abstraction or that the PostgreSQL adapter has been compiled. Stage 77/78 experimental PGXS sources remain in the historical archive only; they are NOT the release integration path. The final adapter must be written against the hardened core and protocol.

Default plan: component execution; reference publication attempts verified direct-anchor transfer (flags 1). Small implicit search and learned plan remain optional flags 2 and 6 (or 3 and 7 with transfer). Stage80 learned model did not consistently beat deterministic plans. Stage81 resource bounds and Stage84 validation remain. The 16-variable small-path limit remains, but component execution supports up to 1024 variables. No claim that all graphs at caps are tractable; arc, packet, integer and runtime limits may fail safely. No continuous-domain closure builder in this release; candidate-domain generation must be independently verified for each workload.
