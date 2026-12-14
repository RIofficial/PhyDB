EXTENSION = phydb_evidence
MODULE_big = phydb_evidence
OBJS = phydb_evidence.o r16_objects.o compact_costs.o compact_cache.o native_history.o
DATA = phydb_evidence--1.0.sql phydb_evidence--1.0--1.1.sql phydb_evidence--1.1--1.2.sql phydb_evidence--1.2--1.3.sql phydb_evidence--1.3--1.4.sql phydb_evidence--1.4--1.5.sql phydb_evidence--1.2--1.6.sql phydb_evidence--1.6--1.7.sql phydb_evidence--1.7--1.8.sql phydb_evidence--1.8--1.9.sql phydb_evidence--1.9--1.10.sql phydb_evidence--1.10--1.11.sql phydb_evidence--1.11--1.12.sql phydb_evidence--1.12--1.13.sql phydb_evidence--1.13--1.14.sql phydb_evidence--1.14--1.15.sql
DATA_built = phydb_evidence--1.5--1.6.sql
EXTRA_CLEAN = $(DATA_built)
SHLIB_LINK = -lz -lcrypto

PG_CONFIG ?= pg_config
PGXS := $(shell $(PG_CONFIG) --pgxs)
include $(PGXS)

phydb_evidence--1.5--1.6.sql: $(srcdir)/phydb_evidence--1.2--1.6.sql
	cp $< $@
