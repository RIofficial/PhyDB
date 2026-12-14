# Mathematical specification of the frozen core

Let x_i[0..K_i-1] be strictly increasing integer labels, F_i nonnegative integer costs, and E a simple undirected graph with nonnegative integer D_ij and lambda_ij. Bounds are local inclusive ranks l_i,h_i. Minimize

    Q(z) = sum_i F_i[z_i] + sum_(i,j) lambda_ij |x_i[z_i]-x_j[z_j]|

subject to l_i <= z_i <= h_i and |x_i[z_i]-x_j[z_j]| <= D_ij for every edge. An empty feasible set is infeasible, never a finite optimum. All theorems below refer to these finite domains, not a continuous-domain guarantee.

## Feasibility and graph reduction

Repeatedly intersect each current label slice with [min neighbor-D, max neighbor+D]. The restriction is safe since all feasible values satisfy it. At a nonempty fixed point, the vector of lower endpoints satisfies both directed difference inequalities for each edge; upper endpoints likewise. Thus infeasibility detection is exact for this model. Coordinatewise min/max preserve difference constraints. L1 satisfies Monge inequality; unary terms cancel in meet/join. Hence the objective is submodular on the feasible lattice and minimizers form a sublattice. Not all states between extrema are minimizers; epsilon-minimizers need not be closed.

Threshold encoding z_i >= r represents arbitrary unary cost by telescoping adjacent differences. Integrate discrete absolute distance over adjacent values in the union of two sorted label sets. Monotonicity and drift constraints are implication arcs with safe finite capacity greater than total finite capacity. Prechecked feasible query avoids confusion with hard-constraint violation. Offset accounts for constants and negative unary differences. Flow/cut equality, flow conservation and primal feasibility certify optimum. Overflow/resource errors must not be converted to infeasible.

## Component and tree execution

Disconnected components have Cartesian product feasible domains and additive objectives, so their exact optima sum. For a tree, let g_i(x)=F_i(x)+sum child messages. Message to parent label y is min of g_i(x)+lambda|x-y| over |x-y|<=D. Split at y: lambda*y+min(g_i(x)-lambda*x) on [y-D,y] and -lambda*y+min(g_i(x)+lambda*x) on [y,y+D]. Two monotonic deque sweeps compute both on sorted domains in O(K_i+K_parent); missing support is infinity. Checker uses binary search and segment-tree minima rather than the deque. Root minimum and recovered physical witness establish exact cost. Tree packets require recomputation by checker, not a succinct cryptographic proof.

## Optional small implicit execution

A vertex cover S leaves independent vertices outside S. Conditioning on S makes remaining minima independent. Propagated boxes are split into disjoint subboxes. Lower bound is sum of minimum unary costs in each box plus lambda times pairwise interval distance. Shrinking a box cannot lower this bound. A box can be pruned against a feasible incumbent if lower bound >= incumbent. Every leaf must prove empty, pruned, or exact conditional minimum; splits cover the parent. When budget fails, use exact component/flow fallback. At most 16 variables in small path. Weighted cover planner in larger path is a planning primitive, not large-scale implicit search.

## Anchored proof transfer

Under identical immutable model and base domain, let q_a be certified global optimum and z_a its feasible witness. For a new restricted domain B within the original domain, let d_i(k)=F_b[i,k]-F_a[i,k]. A valid lower bound is L=q_a+sum_i min_{k in B_i} d_i(k). If z_a lies in B, U=q_a+sum_i d_i(z_a_i) is a feasible cost. L=U certifies current optimum; otherwise use exact solve. This does NOT transfer the old flow to the new graph. A detached anchor binds model, old costs and a checked self-contained global proof. All transfer certificates are directly anchored, no recursively nested transfer proofs. The standalone pure verifier deliberately rejects kind 2 packets without a verified anchor context. Reference storage performs the contextual check by recomputing the transfer. Pure transfer API extraction is a PostgreSQL integration task.

Under fixed feasible domain, perturbation oscillation max Delta-min Delta is a quotient metric modulo additive constants on objective functions restricted to that domain. Each feasible-region optimality margin changes by at most this oscillation. This is historical theoretical context; the frozen runtime implements the above exact closure test, not all historical parametric indexes.

## Durable integrity and trust

Domain-separated object hash H(tag || canonical uncompressed payload) and immutable contents bind a version root to model, costs, query proofs and parent. Compression does not change raw bytes. Garbage collection retains the content closure of retained version roots, including detached anchor objects but not all historical parent manifests. If trusted signer verified prefix, signature over current head/window establishes a trusted math checkpoint; all retained contents must still be validated. Later math must be checked. External trusted root and earliest retained version are required for rollback and prefix truncation detection. Deleted history cannot be fully re-audited. Hashes prove commitment consistency, not correctness of the underlying measurements or signer honesty.

These mechanisms combine classical difference constraints, submodularity, minimum cuts, tree DP, content addressing and signatures. Their individual novelty is not claimed. Prior art and independent database baselines remain research tasks. Do not describe historical prototype features that are absent from release as implemented here.
