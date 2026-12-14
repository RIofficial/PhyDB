# PostgreSQL 总装手册 / Integration gates for Codex

目标：使用已冻结的 PhyDB 数学内核和证据协议，在真正的 PostgreSQL 环境完成扩展，再逐步推进执行节点和优化器融合。不要把 SQLite 文件作为 PostgreSQL 的旁路事务数据库。不要在没有编译验收时宣称完成。所有阶段都要实际保存命令、输出、版本与 commit。

## Gate 0 — baseline and environment

- 记录用户选择的 PostgreSQL 源码版本/commit、平台、compiler、配置选项。构建原始 PostgreSQL，执行原生回归；保存日志。需要有 server headers、PGXS 或 PostgreSQL 源码及服务端工具。使用非 root 用户 initdb。此环境未验收真实服务器。禁止未经用户同意推送未公开研究内容。
- 运行 PhyDB standalone 完整 CMake/CTest、pure-only、sanitizer（README）。固定 golden fixture。将本工程独立纳入仓库，保留原始压缩包和完整历史实验。若使用其它 PostgreSQL 版本，实际查阅该版本 API；不要直接猜测内部钩子。

## Gate 1 — SQL extension (pure compute)

- 从 `include/core84.h` 接入 `phydb_core`，不链接 `phydb_storage`。提供最小 SQL UDF (proposed names): `phydb_solve`, `phydb_verify`, `phydb_result`. 暂用 bigint arrays + bytea/bigint[] packet，明确数组下标转换。对于多维/NULL/非预期下界、长度不符、负权重、数值溢出等输入，显式拒绝或定义并测试规范化规则。
- SQL 端真正检查数组实际长度和类型，复制到稳定内存，限制每次分配及总包大小。`p84_solve` 0/-1/-2 与 infeasible packet 是不同语义。先验证再解析结果；不能把 q=-1 和资源错误合并。SQL 错误在 C++ RAII 全部清理后抛出；不可让 PostgreSQL longjmp 穿过 C++ 活跃栈帧。检查 PostgreSQL 中断和语句超时，先在调用边界检查，下一步实现循环内协作取消/资源配额。
- 实际创建扩展、执行 SQL、有解/无解/恶意包/错误长度、可复现小域穷举、内核 C ABI 与 SQL 结果对照。通过后才推进 Gate 2。

## Gate 2 — native evidence transactions

Proposed relational mapping (not shipped as executed SQL): model instance and immutable model hash, object table keyed by raw hash with type/codec/raw length/payload, version catalog keyed by (model,version), head row per model, signed retention floor. Use exact constraints for references and byte lengths, version ranges, immutable rows and strict privileges. A multi-model database requires explicit isolation and per-model HEAD; reference backend is single model. No direct writes by untrusted roles; use secure search_path and least privilege. Review extension ownership and security-definer usage.

Port from `storage/storage84.cpp`; canonical layout in docs/FORMAT83.md. Use PostgreSQL's WAL/MVCC/transactions, not nested SQLite/COMMIT in SQL function. Use transaction-safe read snapshots. Reference transfer helper is `static transfer` in storage; extract a pure checked-anchor helper using same equations, validate old global proof before transfer, compare exact packet. Test against original storage and fixture, do not replace with heuristic.

Publish algorithm in a single PG transaction:
1. Resolve model and read trusted expected head, validate actual inputs and nested boxes.
2. Acquire per-model head row lock (or use verified CAS protocol); compare head root, reject stale writer. Verify prior anchor against same immutable model.
3. Produce checked packets for global then all restrictions, no partial result acceptance. Construct canonical cost tree and detached anchor. For global success by transfer use old A; fresh feasible use new A; infeasible clears A.
4. Insert content-addressed objects with conflict handling (on existing hash verify decoded canonical bytes/type). Insert V and atomically move HEAD. Preserve outer transaction semantics: rollback undoes every object/catalog/head change. No explicit internal COMMIT. Do not expose process crash injection.
5. Read historical result by trusted root, verify catalog, complete anchor chain/context and proof; new historical query uses authenticated model/cost and nested bounds. `p84_audit_retained` equivalent must check trusted head/earliest in same snapshot. Support root export and cost proof with checked geometry and externally trusted model.

Golden acceptance: compare `tests/fixtures/format83.json` model, versions, headers, hashes, raw payloads and retained anchor hashes for deterministic same plan/layout. Hash roots need not match for other valid plan/witness choices; compare optimal values and verify each packet separately. Never regenerate fixture to make a failing test pass. Ensure raw vs compressed canonical roots match. Independent SQL/host test can use exhaustive enumeration, not only self-reference.

## Gate 3 — checkpoints, GC and failure semantics

External signing service or trusted operator must audit prefix before signing; no database-resident test private key. Signed checkpoint bound to exact head and requested W. Maintain independently authenticated head and actual earliest index; design rollback/freshness and cross-system publication/recovery explicitly (not solved in prototype). Lock head; verify signature and retained catalog, mark all live V,M,Q,A,P,cost descendants; do not traverse historical parent beyond cut. Delete unreferenced objects and retired versions, write floor in same PG transaction. Shared cross-model object GC must protect all models and snapshots. Use native MVCC to protect already-visible readers. VACUUM, WAL retention, replication and backup retention are separate from logical GC. Ensure old anchor remains verifiable after source version deletion.

Acceptance (actual PostgreSQL sessions and subprocesses): simultaneous writers same expected head exactly one success; valid batch rollback on invalid final entry; repeatable-read reader before/after update and GC; server restart/crash pre/post commit and pre/post prune; old root/earliest mismatch and gap/duplicate catalog corruption; bad proof/hash/codec/signature; old anchor damage; missing object; overcapacity, allocation failure, statement cancellation; permission bypass attempts. Record committed roots, mathematical values and physical consistency. Use appropriate crash simulation without destructive operations on unrelated data. Real power loss distinct from process kill.

## Gate 4 — planner/executor integration

Only after SQL extension + persistence regression pass, design physical query expression/relation mapping and integrate PostgreSQL planner/executor. First use standard SQL surface. Optional custom scan/plan node only if it represents actual work and measurable benefit; define cost model and EXPLAIN, quals/pushdown semantics, tuple slots, memory context and rescan/parallel/transaction behavior. Do not imply generic relational join semantics from finite-domain optimization. Preserve solver contract. Parser syntax extension only after operator/API stable and user approves. Default deterministic plan; AI model experimental and opt-in. Add optimizer comparison under held-out topology/measurement groups; no training leakage, no using true optimum as cold-start seed. No optimizer override of proof acceptance.

## Gate 5 — benchmark and research deliverable

Measure full end-to-end latency/throughput, P50/P95, peak memory, storage incl TOAST/indexes/WAL, cold/warm starts, verification time, update regimes, pruning/checkpoint overhead and recovery. Use same input model and mathematical semantics, output/proof obligations, durability/isolation, resources. Independent SQL/DB baseline must perform equivalent task (e.g. exhaustive SQL where feasible, independent solver with same certificate policy). Separate algorithm acceleration from language/graph-build savings, certificate payload from disk footprint, trusted checkpoint from full math audit. Include comparable PG native storage baseline, external baselines with real code and version, no invented data. Keep negative results. Archive reproducible scripts/inputs/outputs with user approval, not public without authorization.

Deliver: branch and commits, actual PG build/runtime logs, SQL regression and native integration tests, measured end-to-end benchmark, API/schema/migration/rollback notes, known limitations. Stage85 freeze is a research-core handoff, not a claim of production or top-tier-paper readiness. If a gate fails, stop at the failing gate and report the exact error and reproducible command. Do not add Stage86 solely to conceal integration failure.
