#!/usr/bin/env python3
"""Exercise the planned batch SQL surface on a live PostgreSQL instance."""

import argparse
import json
from pathlib import Path

from compare_planner_strategies import compare_strategies
from regress import ALICE, BOB, EVIDENCE, ZERO, Database, Session, arr, bits, fixture_vectors, ident, publish


def batch(vectors, strategy=None):
    args = ','.join(map(arr, vectors))
    option = f",'{strategy}'" if strategy else ''
    return f'public.phydb_solve_batch({args}{option})'


def historical(model, root, lower=None, upper=None):
    options = '' if lower is None else f',{arr(lower)},{arr(upper)}'
    return f'{EVIDENCE}.query_batch_at({model},{bits(root)}{options})'


def explain(db, sql, *, prelude='', analyze=False, user=None):
    options = 'ANALYZE, BUFFERS, FORMAT JSON' if analyze else 'FORMAT JSON'
    return json.loads(db.run(f'{prelude}\nEXPLAIN ({options}) {sql};', user))[0]


def nodes(plan):
    yield plan
    for child in plan.get('Plans', []):
        yield from nodes(child)


def save(logs, name, plan):
    (logs / f'{name}.json').write_text(json.dumps(plan, indent=2) + '\n', encoding='utf-8')


def migrate_history(db, fixture):
    db.initialize_roles()
    model = ident(1)
    roots = [ZERO]
    for row in fixture['versions'][:2]:
        call = publish(model, roots[-1], fixture_vectors(fixture, row['costs']))
        root = db.run(f"SELECT encode({call},'hex');", ALICE)
        assert root == row['root']
        roots.append(bytes.fromhex(root))
    db.run('ALTER EXTENSION phydb UPDATE TO \'1.1\'; ALTER EXTENSION phydb_evidence UPDATE TO \'1.2\';')
    assert db.run("SELECT extversion FROM pg_extension WHERE extname IN ('phydb','phydb_evidence') ORDER BY extname;") == '1.1\n1.2'
    db.run(f'GRANT EXECUTE ON FUNCTION {EVIDENCE}.query_batch_at(uuid,bytea,bigint[],bigint[],text) TO {ALICE}, {BOB};')
    assert db.run(f'SELECT {EVIDENCE}.audit({model},{bits(roots[-1])},0);', ALICE) == '2'
    print('Upgrades to compute 1.1 and evidence 1.2 retained and audited both existing versions')
    return model, roots[1:]


def batch_semantics(db, fixture):
    for row in fixture['versions']:
        vectors = fixture_vectors(fixture, row['costs'])
        o, x, f, e, l, h, rl, rh = map(arr, vectors)
        for strategy in (None, 'small', 'learned'):
            sql = f'''SELECT q.query_index, q.feasible, q.objective,
                         public.phydb_verify({o},{x},{f},{e},
                            CASE q.query_index WHEN 0 THEN {l} WHEN 1 THEN ({rl})[1:2] ELSE ({rl})[3:4] END,
                            CASE q.query_index WHEN 0 THEN {h} WHEN 1 THEN ({rh})[1:2] ELSE ({rh})[3:4] END,
                            q.packet), q.ranks
                       FROM {batch(vectors, strategy)} q ORDER BY q.query_index;'''
            rows = [value.split('|') for value in db.run(sql).splitlines()]
            assert len(rows) == 3
            for index, (actual, expected) in enumerate(zip(rows, row['headers'])):
                feasible = expected[0] != -1
                assert actual[:4] == [str(index), 't' if feasible else 'f', str(expected[0]) if feasible else '', 't']
                if not feasible:
                    assert actual[4] == ''

    vectors = fixture_vectors(fixture, fixture['versions'][0]['costs'])
    db.run(f'SELECT * FROM {batch((*vectors[:6], [0], [1]))};', failure='22023')
    db.run(f'SELECT * FROM {batch((*vectors[:7], [1, 1, 3, 2]))};', failure='22023')
    db.run(f'SELECT * FROM {batch((*vectors[:6], [0] * 130, [2] * 130))};', failure='54000')
    db.run(f"SELECT * FROM {batch(vectors, 'unsupported')};", failure='22023')
    print('27/27 fixture rows had correct feasibility, objective and independently checked SQL certificates across three strategies; invalid batches rejected')


def planner_tests(db, fixture, logs):
    vectors = fixture_vectors(fixture, fixture['versions'][0]['costs'])
    relation = batch(vectors)
    small = explain(db, f'SELECT * FROM {batch((*vectors[:6], [], []))}')['Plan']
    plan = explain(db, f'SELECT * FROM {relation}', analyze=True)
    scan = plan['Plan']
    assert small['Plan Rows'] == 1 and scan['Node Type'] == 'Function Scan' and scan['Plan Rows'] == 3
    assert scan['Actual Rows'] == 3 and scan['Startup Cost'] > small['Startup Cost']
    save(logs, 'explain-constant-batch', plan)

    dense_edges = [entry for i in range(48) for j in range(i + 1, 48) for entry in (i, j, 0, 1)]
    fixed = (range(49), [0] * 48, [0] * 48)
    sparse = (*fixed, [], [0] * 48, [0] * 48, [], [])
    dense = (*fixed, dense_edges, *sparse[4:])
    costs = [explain(db, f'SELECT * FROM {batch(model)}')['Plan']['Startup Cost'] for model in (sparse, dense)]
    assert costs[1] > 10 * costs[0], costs

    prep = ('SET plan_cache_mode = force_generic_plan; PREPARE physical(bigint[],bigint[]) AS '
            f'SELECT * FROM public.phydb_solve_batch({",".join(map(arr, vectors[:6]))},$1,$2);')
    generic = explain(db, f'EXECUTE physical({arr(vectors[6])},{arr(vectors[7])})', prelude=prep, analyze=True)
    assert generic['Plan']['Plan Rows'] == 9 and generic['Plan']['Actual Rows'] == 3
    save(logs, 'explain-generic-plan', generic)

    filtered = explain(db, f'SELECT objective FROM {relation} WHERE query_index > 0 AND feasible', analyze=True)
    assert filtered['Plan']['Actual Rows'] == 1 and filtered['Plan']['Rows Removed by Filter'] == 2
    save(logs, 'explain-filter', filtered)

    # Force a parameterized rescan across distinct typed physical cost rows.
    inputs = ','.join(f'({row["version"]},{arr(row["costs"])})' for row in fixture['versions'])
    o, x, _, e, l, h = map(arr, vectors[:6])
    sql = (f'SELECT m.id,q.objective FROM (VALUES {inputs}) m(id,costs) CROSS JOIN LATERAL '
           f'public.phydb_solve_batch({o},{x},m.costs,{e},{l},{h}) q ORDER BY m.id')
    lateral = explain(db, sql, prelude='SET enable_memoize = off;', analyze=True)
    rescans = [node for node in nodes(lateral['Plan']) if node['Node Type'] == 'Function Scan']
    assert len(rescans) == 1 and rescans[0]['Actual Loops'] == 3
    assert db.run(sql + ';') == '0|0\n1|2\n2|0'
    assert all(node['Node Type'] not in ('Gather', 'Gather Merge') for node in nodes(lateral['Plan']))
    save(logs, 'explain-lateral-rescan', lateral)

    spill_sql = '''SELECT count(*) FROM public.phydb_solve_batch(
        ARRAY(SELECT generate_series(0,1024)::bigint),
        array_fill(0::bigint, ARRAY[1024]), array_fill(1::bigint, ARRAY[1024]), ARRAY[]::bigint[],
        array_fill(0::bigint, ARRAY[1024]), array_fill(0::bigint, ARRAY[1024]),
        array_fill(0::bigint, ARRAY[65536]), array_fill(0::bigint, ARRAY[65536]))'''
    spill = explain(db, spill_sql, prelude="SET work_mem = '64kB';", analyze=True)
    assert spill['Plan']['Temp Written Blocks'] > 0 and db.run(spill_sql + ';') == '65'
    save(logs, 'explain-work-mem-spill', spill)
    print(f"Planner/executor: exact constant estimates 1 and 3, dense/sparse startup cost {costs[1]}/{costs[0]}, "
          'generic estimate 9, 3 parameter rescans, '
          f"quals applied to completed rows, 65-row materialization spilled {spill['Plan']['Temp Written Blocks']} temp blocks")


def stored_history_tests(db, fixture, model, roots, logs):
    root = roots[-1]
    vectors = fixture_vectors(fixture, fixture['versions'][1]['costs'])
    call = historical(model, root, vectors[6], vectors[7])
    sql = f'SELECT query_index,objective,feasible FROM {call} ORDER BY query_index'
    assert db.run(sql + ';', ALICE) == '0|2|t\n1|2|t\n2||f'
    plan = explain(db, f'SELECT * FROM {call}', user=ALICE, analyze=True)
    assert plan['Plan']['Node Type'] == 'Function Scan' and plan['Plan']['Actual Rows'] == 3
    save(logs, 'explain-historical-batch', plan)
    db.run(sql + ';', BOB, '42501')
    db.run(f'SELECT * FROM {historical(model, ZERO)};', ALICE, 'XX001')

    final = fixture['versions'][2]
    newest = publish(model, root, fixture_vectors(fixture, final['costs']))
    old_snapshot = f'SELECT q.objective FROM {EVIDENCE}.head({model}) h CROSS JOIN LATERAL '
    old_snapshot += f'{EVIDENCE}.query_batch_at({model},h.root) q;'
    with Session(db, ALICE) as reader:
        assert reader.command('BEGIN ISOLATION LEVEL REPEATABLE READ; ' + old_snapshot) == '2'
        assert db.run(f"SELECT encode({newest},'hex');", ALICE) == final['root']
        assert reader.command(old_snapshot) == '2'
        assert reader.command('COMMIT; ' + old_snapshot) == '0'
    assert db.run(sql + ';', ALICE) == '0|2|t\n1|2|t\n2||f'
    print('Stored-query plan preserved authorization, historical root results and Repeatable Read across a concurrent publication')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--psql', required=True)
    parser.add_argument('--fixture', type=Path, required=True)
    parser.add_argument('--logs', type=Path, required=True)
    args = parser.parse_args()
    fixture = json.loads(args.fixture.read_text(encoding='utf-8'))
    db = Database(args.psql)
    model, roots = migrate_history(db, fixture)
    batch_semantics(db, fixture)
    planner_tests(db, fixture, args.logs)
    stored_history_tests(db, fixture, model, roots, args.logs)
    compare_strategies(db.run, args.logs)


if __name__ == '__main__':
    main()
