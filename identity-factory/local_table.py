"""Local stand-in for [SOA].[dbo].[My_Rush_Jobs]. SQLite on this laptop, not VDI SQL."""

from __future__ import annotations

import sqlite3
from pathlib import Path

from user_payload import MY_RUSH_JOBS_COLUMNS

DATA_DIR = Path(__file__).resolve().parent / "data"
DB_PATH = DATA_DIR / "My_Rush_Jobs.sqlite"
LATEST_SQL_PATH = DATA_DIR / "latest_insert.sql"


def _connect() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    rest = ", ".join(f'"{c}" TEXT' for c in MY_RUSH_JOBS_COLUMNS[1:])
    conn.execute(
        f'CREATE TABLE IF NOT EXISTS My_Rush_Jobs ("{MY_RUSH_JOBS_COLUMNS[0]}" TEXT PRIMARY KEY, {rest})'
    )
    # CREATE TABLE IF NOT EXISTS is a no-op on an already-existing local
    # file — a .sqlite created before a column was added to
    # MY_RUSH_JOBS_COLUMNS (e.g. Academic_Program/School, 2026-10-08) is
    # left on the old schema and INSERTs into the new column fail. Self-heal
    # by adding whatever's missing, so this doesn't recur on every teammate's
    # machine each time the schema grows.
    existing = {row[1] for row in conn.execute("PRAGMA table_info(My_Rush_Jobs)")}
    for column in MY_RUSH_JOBS_COLUMNS:
        if column not in existing:
            conn.execute(f'ALTER TABLE My_Rush_Jobs ADD COLUMN "{column}" TEXT')
    return conn


def used_lex_ids() -> set[str]:
    """Every Lex_ID already in the local My_Rush_Jobs table."""
    if not DB_PATH.exists():
        return set()
    conn = _connect()
    try:
        return {str(r[0]) for r in conn.execute('SELECT "Lex_ID" FROM My_Rush_Jobs WHERE "Lex_ID" IS NOT NULL')}
    finally:
        conn.close()


def save_row(row: dict) -> Path:
    values = [row.get(c) for c in MY_RUSH_JOBS_COLUMNS]
    placeholders = ", ".join("?" for _ in MY_RUSH_JOBS_COLUMNS)
    col_sql = ", ".join(f'"{c}"' for c in MY_RUSH_JOBS_COLUMNS)
    conn = _connect()
    try:
        conn.execute(
            f"INSERT OR REPLACE INTO My_Rush_Jobs ({col_sql}) VALUES ({placeholders})",
            values,
        )
        conn.commit()
    finally:
        conn.close()
    LATEST_SQL_PATH.write_text(to_insert_sql(row), encoding="utf-8")
    return DB_PATH


def to_insert_sql(row: dict) -> str:
    def lit(value) -> str:
        if value is None:
            return "NULL"
        return "'" + str(value).replace("'", "''") + "'"

    col_lines = ",\n          ".join(f"[{c}]" for c in MY_RUSH_JOBS_COLUMNS)
    # Block comments (/* ... */), not line comments (-- ...): this text gets
    # typed into SSMS via SendKeys after scripts/ssms-capture.ps1 flattens
    # all whitespace (including newlines) to single spaces. A line comment
    # has no newline left to end at once flattened, so it swallows everything
    # after it on the "line" — including the closing ) and ; — which is
    # exactly what broke the first live INSERT attempt.
    val_lines = ",\n      ".join(f"{lit(row.get(c))} /* {c} */" for c in MY_RUSH_JOBS_COLUMNS)
    return (
        "INSERT INTO [SOA].[dbo].[My_Rush_Jobs]\n"
        f"          ({col_lines})\n"
        "    VALUES\n"
        f"      ({val_lines});\n"
    )


def format_row_table(row: dict) -> str:
    lines = [f"{'Column':<32}  Value", "-" * 72]
    for col in MY_RUSH_JOBS_COLUMNS:
        value = row.get(col)
        shown = "NULL" if value is None else str(value)
        lines.append(f"{col:<32}  {shown}")
    return "\n".join(lines)
