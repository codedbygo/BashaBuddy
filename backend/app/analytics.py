"""App-wide usage counts in SQLite. Counts only: never message text, profiles, audio or anything personal.

One row per (day, kind, key) with a counter, e.g. ("2026-12-13", "language", "ta", 41).
People are counted by a random id the browser makes per visit (no name, phone or device id), kept per day.
"""

import logging
import os
import re
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

log = logging.getLogger("bhashabuddy.analytics")

IST = timezone(timedelta(hours=5, minutes=30))  # India has no daylight saving, so a fixed offset is exact
# Vercel's filesystem is read-only except /tmp, and /tmp is wiped when the function restarts.
DEFAULT_DB = "/tmp/bhashabuddy-analytics.db" if os.getenv("VERCEL") else str(Path(__file__).parent.parent / "data" / "analytics.db")
DB_PATH = os.getenv("ANALYTICS_DB", DEFAULT_DB)

KINDS = ("chat", "voice", "language", "intent", "service", "topic", "feedback", "finder")
SESSION_RE = re.compile(r"^[A-Za-z0-9-]{8,64}$")


def _connect() -> sqlite3.Connection:
    con = sqlite3.connect(DB_PATH, timeout=5)
    con.execute("CREATE TABLE IF NOT EXISTS counts (day TEXT, kind TEXT, key TEXT, n INTEGER NOT NULL,"
                " PRIMARY KEY (day, kind, key))")
    con.execute("CREATE TABLE IF NOT EXISTS visitors (day TEXT, sid TEXT, PRIMARY KEY (day, sid))")
    return con


def today() -> str:
    return datetime.now(IST).date().isoformat()


def record(*events: tuple[str, str], session: str | None = None) -> None:
    """Adds 1 to each (kind, key) for today and notes the visit id. Never raises: analytics must not break an answer."""
    try:
        with _connect() as con:
            con.executemany("INSERT INTO counts VALUES (?, ?, ?, 1) ON CONFLICT (day, kind, key) DO UPDATE SET n = n + 1",
                            [(today(), kind, key) for kind, key in events])
            if session and SESSION_RE.match(session):
                con.execute("INSERT OR IGNORE INTO visitors VALUES (?, ?)", (today(), session))
        con.close()
    except sqlite3.Error:
        log.exception("Could not record analytics")


def summary(days: int = 14) -> dict:
    """Totals per kind over the last `days` days, plus chats per day (oldest first, 0 for quiet days)."""
    end = datetime.now(IST).date()
    since = (end - timedelta(days=days - 1)).isoformat()
    try:
        with _connect() as con:
            rows = con.execute("SELECT day, kind, key, n FROM counts WHERE day >= ?", (since,)).fetchall()
            people_per_day = dict(con.execute("SELECT day, COUNT(*) FROM visitors WHERE day >= ? GROUP BY day", (since,)).fetchall())
            people = con.execute("SELECT COUNT(DISTINCT sid) FROM visitors WHERE day >= ?", (since,)).fetchone()[0]
        con.close()
    except sqlite3.Error:
        log.exception("Could not read analytics")
        rows, people_per_day, people = [], {}, 0
    totals: dict[str, dict[str, int]] = {kind: {} for kind in KINDS}
    per_day: dict[str, int] = {}
    for day, kind, key, n in rows:
        if kind in totals:
            totals[kind][key] = totals[kind].get(key, 0) + n
        if kind == "chat":
            per_day[day] = per_day.get(day, 0) + n
    return {
        "days": [{"day": d, "chats": per_day.get(d, 0), "people": people_per_day.get(d, 0)}
                 for d in ((end - timedelta(days=i)).isoformat() for i in range(days - 1, -1, -1))],
        "people": people,
        "chats": totals["chat"].get("all", 0),
        "voice": totals["voice"].get("all", 0),
        "finder": totals["finder"].get("all", 0),
        "languages": totals["language"],
        "intents": totals["intent"],
        "services": totals["service"],
        # "ration-card|documents": which service and what about it. The ten most asked.
        "top_questions": [{"service": k.split("|")[0], "intent": k.split("|")[1], "n": n}
                          for k, n in sorted(totals["topic"].items(), key=lambda kv: -kv[1])[:10]],
        "feedback": {"helpful": totals["feedback"].get("helpful", 0), "not_helpful": totals["feedback"].get("not_helpful", 0)},
        "not_covered": totals["intent"].get("unknown", 0),
        "storage": "temporary" if DB_PATH.startswith("/tmp") else "file",
    }
