"""App-wide usage counts. Counts only: never message text, profiles, audio or anything personal.

One counter per (day, kind, key), e.g. ("2026-12-13", "language", "ta", 41).
People are counted by a random id the browser makes per visit (no name, phone or device id), kept per day.

Storage: Upstash Redis when its REST credentials are set (Vercel, where the disk is wiped on restart);
otherwise a SQLite file (local runs and Docker).
"""

import json
import logging
import os
import re
import sqlite3
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

log = logging.getLogger("bhashabuddy.analytics")

IST = timezone(timedelta(hours=5, minutes=30))  # India has no daylight saving, so a fixed offset is exact
# Vercel's filesystem is read-only except /tmp, and /tmp is wiped when the function restarts.
DEFAULT_DB = "/tmp/bhashabuddy-analytics.db" if os.getenv("VERCEL") else str(Path(__file__).parent.parent / "data" / "analytics.db")
DB_PATH = os.getenv("ANALYTICS_DB", DEFAULT_DB)

# Vercel's Upstash integration sets KV_REST_API_*; a database made on upstash.com gives UPSTASH_REDIS_REST_*.
REDIS_URL = (os.getenv("UPSTASH_REDIS_REST_URL") or os.getenv("KV_REST_API_URL") or "").rstrip("/")
REDIS_TOKEN = os.getenv("UPSTASH_REDIS_REST_TOKEN") or os.getenv("KV_REST_API_TOKEN") or ""
KEEP_SECONDS = 400 * 24 * 3600  # Redis keys expire after about 13 months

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


def _redis(commands: list[list]) -> list:
    """Runs commands in one Upstash REST pipeline call; returns each command's result."""
    req = urllib.request.Request(f"{REDIS_URL}/pipeline", data=json.dumps(commands).encode(), method="POST",
                                 headers={"Authorization": f"Bearer {REDIS_TOKEN}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=3) as res:  # ponytail: blocking call; endpoints are sync, so it runs in FastAPI's threadpool
        return [r.get("result") for r in json.load(res)]


def record(*events: tuple[str, str], session: str | None = None) -> None:
    """Adds 1 to each (kind, key) for today and notes the visit id. Never raises: analytics must not break an answer."""
    day, visitor = today(), session if session and SESSION_RE.match(session) else None
    if REDIS_URL:
        cmds: list[list] = [["HINCRBY", f"bb:c:{day}", f"{kind}|{key}", 1] for kind, key in events]
        cmds.append(["EXPIRE", f"bb:c:{day}", KEEP_SECONDS])
        if visitor:  # HyperLogLog: counts distinct visitors in 12 KB, without keeping the ids readable
            cmds += [["PFADD", f"bb:v:{day}", visitor], ["EXPIRE", f"bb:v:{day}", KEEP_SECONDS]]
        try:
            _redis(cmds)
        except Exception:
            log.exception("Could not record analytics")
        return
    try:
        with _connect() as con:
            con.executemany("INSERT INTO counts VALUES (?, ?, ?, 1) ON CONFLICT (day, kind, key) DO UPDATE SET n = n + 1",
                            [(today(), kind, key) for kind, key in events])
            if visitor:
                con.execute("INSERT OR IGNORE INTO visitors VALUES (?, ?)", (day, visitor))
        con.close()
    except sqlite3.Error:
        log.exception("Could not record analytics")


def resettable() -> bool:
    """Only a laptop run may clear its counts (the Reset button before a demo). On a public host anyone could wipe them.
    Local means SQLite, or Redis on this machine (docker compose up -d redis redis-http)."""
    local_redis = urllib.parse.urlparse(REDIS_URL).hostname in ("localhost", "127.0.0.1")
    return not os.getenv("VERCEL") and (not REDIS_URL or local_redis)


def reset() -> None:
    if REDIS_URL:
        keys = (_redis([["KEYS", "bb:c:*"]])[0] or []) + (_redis([["KEYS", "bb:v:*"]])[0] or [])
        if keys:
            _redis([["DEL", *keys]])
        return
    with _connect() as con:
        con.execute("DELETE FROM counts")
        con.execute("DELETE FROM visitors")


def summary(days: int = 14) -> dict:
    """Totals per kind over the last `days` days, plus chats per day (oldest first, 0 for quiet days)."""
    end = datetime.now(IST).date()
    day_list = [(end - timedelta(days=i)).isoformat() for i in range(days - 1, -1, -1)]
    rows, people_per_day, people = _load_redis(day_list) if REDIS_URL else _load_sqlite(day_list[0])
    totals: dict[str, dict[str, int]] = {kind: {} for kind in KINDS}
    per_day: dict[str, int] = {}
    for day, kind, key, n in rows:
        if kind in totals:
            totals[kind][key] = totals[kind].get(key, 0) + n
        if kind == "chat":
            per_day[day] = per_day.get(day, 0) + n
    return {
        "days": [{"day": d, "chats": per_day.get(d, 0), "people": people_per_day.get(d, 0)} for d in day_list],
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
        "storage": "redis" if REDIS_URL else "temporary" if DB_PATH.startswith("/tmp") else "file",
        "resettable": resettable(),
    }


Loaded = tuple[list[tuple[str, str, str, int]], dict[str, int], int]


def _load_sqlite(since: str) -> Loaded:
    try:
        with _connect() as con:
            rows = con.execute("SELECT day, kind, key, n FROM counts WHERE day >= ?", (since,)).fetchall()
            per_day = dict(con.execute("SELECT day, COUNT(*) FROM visitors WHERE day >= ? GROUP BY day", (since,)).fetchall())
            people = con.execute("SELECT COUNT(DISTINCT sid) FROM visitors WHERE day >= ?", (since,)).fetchone()[0]
        con.close()
        return rows, per_day, people
    except sqlite3.Error:
        log.exception("Could not read analytics")
        return [], {}, 0


def _load_redis(day_list: list[str]) -> Loaded:
    try:
        res = _redis([["HGETALL", f"bb:c:{d}"] for d in day_list] + [["PFCOUNT", f"bb:v:{d}"] for d in day_list]
                     + [["PFCOUNT", *(f"bb:v:{d}" for d in day_list)]])  # PFCOUNT over several keys = distinct people overall
    except Exception:
        log.exception("Could not read analytics")
        return [], {}, 0
    n = len(day_list)
    rows = []
    for day, flat in zip(day_list, res[:n]):
        flat = flat or []
        for field, value in zip(flat[::2], flat[1::2]):
            kind, _, key = field.partition("|")
            rows.append((day, kind, key, int(value)))
    per_day = {d: int(c or 0) for d, c in zip(day_list, res[n:2 * n]) if c}
    return rows, per_day, int(res[-1] or 0)
