# Frozen native ABI (release 1.0, existing p84/p83 symbols)

Include `core84.h` (C compatible). `p84_span.count` and `cap` are counts of signed int64 elements, NOT byte counts. Caller owns all buffers. They must be valid, adequately allocated, stable for the duration, and disjoint where written. Empty edge arrays may have NULL pointer with zero count. All ranks, offsets and indices are zero-based. Edges in input order are part of canonical model identity; don't reorder for a stable root.

| Field | Meaning and requirements |
|---|---|
| n | 1..1024 variables |
| k | total labels, n..60000 |
| m | number of unique undirected edges, 0..n(n-1)/2 |
| offsets | n+1, starts 0, ends k, strictly increasing |
| labels | k, each variable slice strictly increasing, -4e9..4e9 |
| costs | k, 0..1e11 |
| edges | 4m, `(i,j,D,lambda)` with 0<=i<j<n, D 0..8e9, lambda 0..1e6 |
| lower, upper | each n; inclusive local ranks, 0<=lower<=upper<K_i |

Additional capacity and integer checks apply, including per-flow-subproblem arc limit 2,000,000. These are accepted input limits, not a guarantee that any combination at every limit can be solved with fixed resources. See implementation for specialized small path limits and safe fallback.

## Pure functions

- `p84_solve(q, flags, out, cap, &used)` returns 0 on a complete checked packet, -1 on malformed input, -2 on resource/exact execution failure. On failure `used=0`; never interpret partial `out`. Cap 2..4,194,304. Use flags 0 for deterministic component execution. Bit 1 (value 2) enables optional small implicit, bit 2 (value 4) enables optional ML and requires bit 1. Bit 0 transfer is used by storage; it does not transfer in the pure API. Flags 4 and 5 invalid. A valid infeasible query succeeds with packet `[0,-1]`.
- `p84_check(q, proof)` returns 1 if self-contained packet is accepted, 0 otherwise (including invalid or resource failure). Only after acceptance call `p83_result_header(n, proof.data, proof.count, out)` with n+1 output slots, returning 0; header `[q, local_ranks...]` or `[-1]` (only first element meaningful). The header parser alone is NOT verification.
- The pure library does not export storage functions. The `core84.h` declarations of `p84_publish`/`p84_audit_retained` are reference backend API declarations; link storage library for those. No cross-version trusted-anchor API in pure library yet. See storage implementation `transfer` and THEORY.md for extraction contract.

Packet kind 0 is component solver packet (`[0, q, n ranks, component count, (kind,len,payload)...]`), or `[0,-1]`. Component kind 0 raw flow, 1 tree DP (no payload), 2 RLE flow. Packet kind 1 embeds small solver p79 self-contained result (flow or search tree). Kind 2 stored transfer is `[2,q,n ranks]`, verified only with bundle's direct anchor and identical model. Never accept kind 2 through `p84_check`; must verify anchor then independently recompute transfer predicate and expected packet. See C source for complete nested codec; golden vectors use deterministic component path.

## Reference backend

`p83_open(path, compress, layout)` returns handle or NULL; compress 0/1, layout 0 flat, 1 Merkle (immutable per DB); `p83_close` once. Separate handles per thread. `p83_error()` thread-local C string valid until subsequent operation. Storage methods return 0 on success, -1 on error; no partial publication. `p83_head(handle,&v,root)` output 65 bytes, lowercase 64 hex + NUL; empty version -1, root 64 zeros. Head read itself is not a trusted external authentication. Expected root from caller is 64 hex bytes, no NUL needed for sized calls.

`p84_publish(handle,expected,64,q,nq,rl,rh,flags,root,65,stats,7)` atomically creates a global result and nq restricted results. `q` includes base bounds, `rl/rh` have nq*n elements. Each nested restriction lies in base bounds. nq 0..64. Output stats: total entries, transfer count, small self-contained count, component self-contained count, infeasible count, sum raw packet bytes, verified old anchor count. Use flags 1 (component + direct transfer). Reference storage uses 2,100,000-element scratch buffer; handles failure explicitly. Stats/root are not reliable on failed call. Caller must retain trusted root only after durable commit. Do not expose raw p83_publish/prune crash parameter to SQL.

`p83_result_at` reads verified header for stored entry index (0 global), requires output n+1 slots. `p83_query_at` returns self-contained packet for a new restricted query. `p83_export_model_cost` can size with NULL output then read, encoding `[LE64 model byte length, LE64 cost byte length, model bytes, cost bytes]`; supplied historical root must be trusted. `p83_cost_proof` only for Merkle layout. `p83_stats` requires 6 slots (versions, objects, payload bytes, cost payload bytes, page count, free pages); `p83_cow_stats` 2 slots (new tree node positions, reused positions), not all hash work. `p83_prune` takes 32-byte public key, 64-byte Ed25519 signature, NUL-terminated root, valid window, crash=0. `p84_audit_retained` uses expected root, externally trusted earliest, public key 32 bytes (or NULL/0 when no signed floor), stats 2 slots (number of versions mathematically rechecked, floor version or -1). Legacy `p83_audit` lacks external earliest pin. All other raw p83 methods require exact buffer sizes as declared in `storage83.h`.

The C ABI is a frozen research contract, not a complete allocator/cancellation API. PostgreSQL must manage memory, exceptions, lock timing and privilege checks and keep C++ RAII separate from longjmp. No exception may escape the adapter. Use independent process limits for untrusted heavy queries until cooperative cancellation is implemented.
