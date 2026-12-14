EXTENSION = phydb
MODULE_big = phydb
OBJS = phydb_pg.o core_bridge.o planner_support.o
DATA = phydb--1.0.sql phydb--1.0--1.1.sql
REGRESS = phydb

PG_CONFIG ?= pg_config
PHYDB_CORE_PREFIX ?= $(abspath ../install-core)
PG_CPPFLAGS += -I$(PHYDB_CORE_PREFIX)/include/phydb
PG_CXXFLAGS += -std=c++17
ifeq ($(PHYDB_R05),1)
PG_CPPFLAGS += -DPHYDB_R05
endif
PHYDB_R12 ?= 1
ifeq ($(PHYDB_R12),1)
PG_CPPFLAGS += -DPHYDB_R12
OBJS += r12_dp.o
endif
SHLIB_LINK += -L$(PHYDB_CORE_PREFIX)/lib -lphydb_core -lstdc++ -Wl,-rpath,'$$ORIGIN'

PGXS := $(shell $(PG_CONFIG) --pgxs)
include $(PGXS)

phydb_pg.o core_bridge.o: core_bridge.h

install: install-phydb-core

.PHONY: install-phydb-core
install-phydb-core: installdirs
	$(INSTALL_SHLIB) "$(PHYDB_CORE_PREFIX)/lib/libphydb_core.so.1" "$(DESTDIR)$(pkglibdir)/libphydb_core.so.1"
