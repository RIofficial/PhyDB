# Canonical evidence format 83 (unchanged by release 1.0)

All ints are signed 64-bit little-endian (LE64), unless stated otherwise. Hashes are 32 raw bytes, not 64 hex bytes in encoded objects. Zero hash is reserved as absent anchor/genesis parent. Content address is SHA256(one ASCII type byte || raw payload). Compression is storage-only: code 0 raw or code 1 zlib; check exact decoded byte length, consumed compressed length, decoded hash and type. Object size <= 32 MiB. Compression level 6, only selected if smaller. Compression-independent roots require identical logical layout, packet and bytes. Flat and Merkle are different logical layouts. Different valid proofs/witnesses may give different roots.

| Type | Canonical raw payload |
|---|---|
| M | LE64 n,k,m, offsets[n+1], labels[k], edges[4m], base lo[n], base hi[n] |
| L | cost int64 sequence, <=128 values |
| N | left child hash, right child hash (64 B) |
| F | flat full cost array (layout=0 only) |
| P | complete signed integer packet, as in ABI.md |
| A | model hash, anchor cost hash, self-contained global proof hash (96 B) |
| Q | anchor hash (zero if none), LE64 count, repeated (lo[n],hi[n], proof hash), entry 0 is exact base box; 1..65 entries |
| V | LE64 version, LE64 k, parent hash, model hash, cost root, bundle hash (144 B) |

Cost tree layout=1: partition flattened cost vector into consecutive 128-element leaves, last shorter. Over leaf indices `[a,b)`, if length 1 use L, otherwise split at `floor((a+b)/2)` and store N(left,right). No padding, duplicate final leaf, or sort of labels. COW compares old decoded contents, recomputes changed subtree paths, preserves identical subtree addresses. Empty database has no V, version -1 and zero root; first V is version 0 with zero parent. Layout fixed in DB config. New versions bind identical M bytes; changing model requires separate model instance, not an ordinary cost update.

Anchor bundle: direct anchor A refers to identical M and a self-contained *feasible global* proof P verified against its own costs and the base box. When current global transfer succeeds, retain old A; when fresh feasible global solve succeeds, create new A bound to current cost/proof; if globally infeasible, clear A and no transfer. All restrictions use that bundle's single A (not one per query). When checking a transfer verify anchor, then compare expected packet under transfer theorem; do not merely compare q or hashes. Prior V row can be removed independently of A. Mark A,M,cost,P and all descendants; V parent link is historical commitment, not live GC edge after trusted checkpoint.

Checkpoint message exactly `ASCII("PHYDB83-CKPT") || LE64(version) || root[32] || LE64(window)`; Ed25519 raw 32-byte public key and 64-byte signature. No NUL in domain tag. `window` 1..1,000,000 in reference backend. Checkpoint signer must independently audit prefix before signing. Signed message binds requested W, not actual earliest retained catalog entry. To detect deletion of old prefix, separately maintain externally trusted earliest retained index with head. It is not contained in the signed message. Recovery verifies chain and all retained objects (including anchors), plus math strictly after checkpoint; signer trusted for earlier math. Retained version numbers contiguous, floor present; no genesis audit of discarded prefix. Do not silently change this format to add earliest without migration/versioning.

Cost proof (Merkle only): raw 144-byte V, LE64 flat index, LE64 leaf byte length, leaf bytes, LE64 path count, then path entries (one byte direction 0 left/1 right, 32-byte sibling hash). Path order root-to-leaf; reconstruct in reverse. Validate index range, exact leaf length, path shape and direction from k and block geometry, all bytes consumed; compare V hash against trusted root and reconstructed cost root against V. Bind model separately to interpret physical label coordinate. A local cost proof is not an optimality proof. This release's storage provides producer, not standalone client proof verifier; independent historical verifier is in full archive.

SQLite reference tables: `cfg(id,layout,format=83)`, `obj(h,t,z,n,b)`, `ver(v,h)`, `head(id,v,h)`, `floor(id,v,h,w,sig)`. SQL mapping is not required to be physically identical; preserve canonical bytes and trust semantics. Example object payloads, roots, and expected headers are in immutable `tests/fixtures/format83.json`.
