#!/usr/bin/env python3
"""Prove the native placeholder lookup uses an indexed, case-insensitive path."""
import re
import sqlite3
import time
from pathlib import Path

source = (Path(__file__).parents[1] / "LR2/LR2_songmanage.cpp").read_text(encoding="utf-8")
index_match = re.search(r'SQL_Run\("(CREATE INDEX IF NOT EXISTS openlr2_table_installed_hash_nocase_idx[^"]+)', source)
query_match = re.search(r'"(SELECT 1 FROM song WHERE hash=\?1 COLLATE NOCASE[^"]+)', source)
assert index_match and query_match, "native source lost the indexed placeholder lookup"
index_sql = index_match.group(1)
query_sql = query_match.group(1)

db = sqlite3.connect(":memory:")
db.execute("CREATE TABLE song(hash TEXT, path TEXT)")
db.executemany("INSERT INTO song VALUES(?,?)", [
    (f"{i:032x}".upper() if i % 2 else f"{i:032x}", f"BMS/{i}/chart.bms")
    for i in range(10000)
])
db.execute(index_sql)
plan = " ".join(str(row[-1]) for row in db.execute("EXPLAIN QUERY PLAN " + query_sql, ("0" * 32,)))
assert "openlr2_table_installed_hash_nocase_idx" in plan and "SEARCH" in plan, plan

expected = "0000000000000000000000000000000a"
db.execute("INSERT INTO song VALUES(?,?)", (expected.upper(), "BMS/installed/chart.bms"))
db.execute("INSERT INTO song VALUES(?,?)", ("f" * 32, "OPENLR2_TABLE_PENDING/" + "f" * 32))
db.execute("CREATE TABLE score(hash TEXT PRIMARY KEY, points INTEGER)")
db.execute("INSERT INTO score VALUES(?,?)", (expected, 123456))
assert db.execute(query_sql, (expected,)).fetchone() is not None
assert db.execute(query_sql, (expected.upper(),)).fetchone() is not None
assert db.execute(query_sql, ("f" * 32,)).fetchone() is None, "placeholder row must not count as installed"
started = time.perf_counter()
for i in range(13336):
    missing_hash = f"{100000 + i:032x}"
    assert db.execute(query_sql, (missing_hash.upper() if i % 2 else missing_hash,)).fetchone() is None
elapsed_ms = round((time.perf_counter() - started) * 1000, 2)
assert db.execute("SELECT points FROM score WHERE hash=?", (expected,)).fetchone() == (123456,)
print(f"table placeholder hash lookup: indexed plan, mixed-case 13,336 checks and score preservation passed ({elapsed_ms} ms)")
