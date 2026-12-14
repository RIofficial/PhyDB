#include "core84.h"

#include <algorithm>
#include <cstdint>
#include <deque>
#include <limits>
#include <stdexcept>
#include <vector>

namespace {
using Int = int64_t;
constexpr Int unreachable = std::numeric_limits<Int>::max() / 2;
constexpr Int dense_budget = 80000000;

struct Edge {
    Int bound;
    Int weight;
};

struct View {
    const p84_query &q;
    std::vector<Edge> path;
    Edge closing{};
    bool cycle;

    explicit View(const p84_query &query) : q(query), path(q.n - 1), cycle(q.n > 2 && q.m == q.n) {
        if (q.m != q.n - 1 && !cycle)
            throw std::invalid_argument("expected an indexed path or ring");
        __int128 upper = static_cast<__int128>(q.n) * 100000000000LL;
        for (int i = 0; i < q.m; ++i) {
            const auto *e = q.edges.data + 4 * i;
            Edge edge{e[2], e[3]};
            if (e[1] == e[0] + 1)
                path[e[0]] = edge;
            else if (cycle && e[0] == 0 && e[1] == q.n - 1)
                closing = edge;
            else
                throw std::invalid_argument("expected adjacent indexed edges");
            upper += static_cast<__int128>(edge.bound) * edge.weight;
        }
        if (upper >= unreachable / 2)
            throw std::overflow_error("R12 objective resource bound");
    }

    int first(int node) const { return q.offsets.data[node] + q.lower.data[node]; }
    int last(int node) const { return q.offsets.data[node] + q.upper.data[node]; }
    Int label(int index) const { return q.labels.data[index]; }
    Int cost(int index) const { return q.costs.data[index]; }
};

Int distance(Int x, Int y) { return x >= y ? x - y : y - x; }

void sweep(const View &v, int node, bool left, std::vector<Int> &values, std::vector<int> &parent) {
    const Edge edge = v.path[node - 1];
    const int direction = left ? 1 : -1;
    int x = left ? v.first(node - 1) : v.last(node - 1);
    int x_end = left ? v.last(node - 1) : v.first(node - 1);
    int y = left ? v.first(node) : v.last(node);
    int y_end = left ? v.last(node) : v.first(node);
    std::deque<int> queue;
    auto key = [&](int k) { return values[k] - direction * edge.weight * v.label(k); };
    for (; direction * (y_end - y) >= 0; y += direction) {
        Int y_label = v.label(y);
        while (direction * (x_end - x) >= 0 && direction * (y_label - v.label(x)) >= 0) {
            if (values[x] != unreachable) {
                while (!queue.empty() && key(queue.back()) > key(x))
                    queue.pop_back();
                queue.push_back(x);
            }
            x += direction;
        }
        while (!queue.empty() && distance(y_label, v.label(queue.front())) > edge.bound)
            queue.pop_front();
        if (!queue.empty()) {
            int winner = queue.front();
            Int candidate = values[winner] + edge.weight * distance(y_label, v.label(winner)) + v.cost(y);
            if (candidate < values[y]) {
                values[y] = candidate;
                parent[y] = winner;
            }
        }
    }
}

void dense(const View &v, int node, std::vector<Int> &values) {
    const Edge edge = v.path[node - 1];
    for (int y = v.first(node); y <= v.last(node); ++y) {
        Int best = unreachable;
        for (int x = v.first(node - 1); x <= v.last(node - 1); ++x) {
            const Int jump = distance(v.label(x), v.label(y));
            if (jump <= edge.bound && values[x] != unreachable)
                best = std::min(best, values[x] + edge.weight * jump + v.cost(y));
        }
        values[y] = best;
    }
}

struct RangeMinima {
    int base = 1;
    std::vector<Int> values;

    RangeMinima(const View &v, int node, const std::vector<Int> &previous, Int slope) {
        const int count = v.last(node) - v.first(node) + 1;
        while (base < count)
            base *= 2;
        values.resize(2 * base, unreachable);
        for (int i = 0; i < count; ++i) {
            int x = v.first(node) + i;
            if (previous[x] != unreachable)
                values[base + i] = previous[x] + slope * v.label(x);
        }
        for (int i = base - 1; i > 0; --i)
            values[i] = std::min(values[2 * i], values[2 * i + 1]);
    }

    Int minimum(int lo, int hi) const {
        Int best = unreachable;
        for (lo += base, hi += base; lo < hi; lo /= 2, hi /= 2) {
            if (lo % 2)
                best = std::min(best, values[lo++]);
            if (hi % 2)
                best = std::min(best, values[--hi]);
        }
        return best;
    }
};

void verify_transition(const View &v, int node, std::vector<Int> &values) {
    const int previous = node - 1;
    if (v.last(previous) - v.first(previous) < 32) {
        dense(v, node, values);
        return;
    }
    Edge edge = v.path[previous];
    const Int *first = v.q.labels.data + v.first(previous);
    const Int *end = v.q.labels.data + v.last(previous) + 1;
    RangeMinima left(v, previous, values, -edge.weight);
    RangeMinima right(v, previous, values, edge.weight);
    for (int y = v.first(node); y <= v.last(node); ++y) {
        Int x = v.label(y);
        auto lo = std::lower_bound(first, end, x - edge.bound) - first;
        auto split_left = std::upper_bound(first, end, x) - first;
        auto split_right = std::lower_bound(first, end, x) - first;
        auto hi = std::upper_bound(first, end, x + edge.bound) - first;
        Int a = left.minimum(lo, split_left);
        Int b = right.minimum(split_right, hi);
        if (a != unreachable) a += edge.weight * x;
        if (b != unreachable) b -= edge.weight * x;
        values[y] = std::min(a, b);
        if (values[y] != unreachable)
            values[y] += v.cost(y);
    }
}

Int exact(const View &v, int64_t *ranks, bool verification) {
    const int n = v.q.n;
    std::vector<Int> values(v.q.k, unreachable);
    std::vector<int> parent(verification ? 0 : v.q.k, -1);
    const int start_cases = v.cycle ? v.last(0) - v.first(0) + 1 : 1;
    Int pairs = 0;
    for (int i = 1; i < n; ++i)
        pairs += static_cast<Int>(v.last(i - 1) - v.first(i - 1) + 1) * (v.last(i) - v.first(i) + 1);
    // The paired SQL API promises bounded exact verification for every emitted candidate.
    if (static_cast<__int128>(pairs) * start_cases > dense_budget)
        throw std::overflow_error("R12 exact verification budget");
    Int best = unreachable;
    for (int first = 0; first < start_cases; ++first) {
        std::fill(values.begin(), values.end(), unreachable);
        if (v.cycle) {
            int start = v.first(0) + first;
            values[start] = v.cost(start);
        } else {
            for (int x = v.first(0); x <= v.last(0); ++x)
                values[x] = v.cost(x);
        }
        for (int node = 1; node < n; ++node) {
            if (verification)
                verify_transition(v, node, values);
            else {
                sweep(v, node, true, values, parent);
                sweep(v, node, false, values, parent);
            }
        }
        for (int x = v.first(n - 1); x <= v.last(n - 1); ++x) {
            if (values[x] == unreachable)
                continue;
            Int objective = values[x];
            if (v.cycle) {
                Int jump = distance(v.label(x), v.label(v.first(0) + first));
                if (jump > v.closing.bound)
                    continue;
                objective += v.closing.weight * jump;
            }
            if (objective < best) {
                best = objective;
                if (ranks) {
                    int at = x;
                    for (int node = n - 1; node >= 0; --node) {
                        ranks[node] = at - v.q.offsets.data[node];
                        if (node > 0)
                            at = parent[at];
                    }
                }
            }
        }
    }
    return best == unreachable ? -1 : best;
}

bool evaluate_witness(const View &v, p84_span witness) {
    if (witness.count == 1)
        return witness.data[0] == -1;
    if (witness.count != static_cast<size_t>(v.q.n) + 1 || witness.data[0] < 0)
        return false;
    Int sum = 0;
    Int first = 0;
    Int previous = 0;
    for (int i = 0; i < v.q.n; ++i) {
        Int rank = witness.data[i + 1];
        if (rank < v.q.lower.data[i] || rank > v.q.upper.data[i])
            return false;
        int at = v.q.offsets.data[i] + rank;
        sum += v.cost(at);
        if (i > 0) {
            Int jump = distance(previous, v.label(at));
            if (jump > v.path[i - 1].bound)
                return false;
            sum += v.path[i - 1].weight * jump;
        } else
            first = v.label(at);
        previous = v.label(at);
    }
    if (v.cycle) {
        Int jump = distance(previous, first);
        if (jump > v.closing.bound)
            return false;
        sum += v.closing.weight * jump;
    }
    return sum == witness.data[0];
}
} // namespace

extern "C" int phydb_r12_solve(const p84_query *query, int64_t *result) noexcept {
    try {
        result[0] = exact(View(*query), result + 1, false);
        return 0;
    } catch (const std::invalid_argument &) {
        return -1;
    } catch (...) {
        return -2;
    }
}

extern "C" int phydb_r12_check(const p84_query *query, p84_span result) noexcept {
    try {
        View view(*query);
        return evaluate_witness(view, result) && exact(view, nullptr, true) == result.data[0];
    } catch (const std::invalid_argument &) {
        return -1;
    } catch (...) {
        return -2;
    }
}
