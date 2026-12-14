#include "core_bridge.h"

// PostgreSQL calls stay on the C side of this boundary.
int
phydb_core_solve(const p84_query *query, int flags, int64_t *packet,
                 size_t capacity, int *used, int64_t *header) noexcept
{
    try {
        int status = p84_solve(query, flags, packet, capacity, used);

        if (status != 0)
            return status;
        if (*used < 2 || static_cast<size_t>(*used) > capacity)
            return -3;
        // p84_solve verifies a complete packet before returning success.
        if (header && p83_result_header(query->n, packet, *used, header) != 0)
            return -3;
        return 0;
    } catch (...) {
        *used = 0;
        return -2;
    }
}

// 1 accepted, 0 rejected by the verifier, -2 native failure.
int
phydb_core_verify(const p84_query *query, p84_span packet,
                  int64_t *header) noexcept
{
    try {
        if (p84_check(query, packet) != 1)
            return 0;
        if (header && p83_result_header(query->n, packet.data,
                                      static_cast<int>(packet.count), header) != 0)
            return -2;
        return 1;
    } catch (...) {
        return -2;
    }
}
