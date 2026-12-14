#pragma once

#include "core84.h"

#ifdef __cplusplus
extern "C" {
#define PHYDB_NOEXCEPT noexcept
#else
#define PHYDB_NOEXCEPT
#endif

int phydb_core_solve(const p84_query *query, int flags, int64_t *packet,
                    size_t capacity, int *used, int64_t *header) PHYDB_NOEXCEPT;
int phydb_core_verify(const p84_query *query, p84_span packet,
                     int64_t *header) PHYDB_NOEXCEPT;

#ifdef __cplusplus
}
#endif
#undef PHYDB_NOEXCEPT
