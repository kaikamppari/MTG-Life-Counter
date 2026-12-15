#!/usr/bin/env python3
"""precompute.py - polite, resumable EDHREC precompute for the Deck Recommender.

Pulls EDHREC's public commander ranking (past 2 years, by deck count), then one
commander page per entry, and writes a slim JSON per commander that drops straight
into the PR #11 build (data/edhrec/<slug>.json, read by recs/ui.js edhrecFor() and
recs/score.mjs indexData()).

Usage:
  python3 precompute.py --top 300            # top 300 commanders by deck count
  python3 precompute.py --top 1000 --start 301   # extend (ranks 301..1000)
  python3 precompute.py --top 300 --refresh  # ignore cache age, refetch all
  python3 precompute.py --top 300 --since 2026-12-01   # refetch files fetched before that date
  python3 precompute.py --slug kalamax-the-stormsire    # one commander by slug
  python3 precompute.py --index              # rebuild index.json + commanders.txt only

Politeness: >= 1.5 s between every request (shared lock file), descriptive
User-Agent, exponential backoff on 429/5xx (honours Retry-After), 7-day cache.
Standard library only.
"""
import argparse, gzip, json, os, sys, time, random
from datetime import datetime, timezone, timedelta
import urllib.request, urllib.error

BASE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(BASE, "edhrec")          # slim per-commander files (build format)
RAW = os.path.join(BASE, "cache", "raw")    # gzipped raw commander pages
LIST_CACHE = os.path.join(BASE, "cache", "lists")
LOCK = os.path.join(BASE, "cache", ".last_request")
LOG = os.path.join(BASE, "failures.json")
HOST = "https://json.edhrec.com/pages/"
RANK_FIRST = "commanders/year.json"         # page 0; next pages via 'more' (commanders/year-past2years-N.json)
UA = ("KaiDeckRecommender/0.2 (personal hobby deck-recs tool; caches 7 days; "
      ">=1.5s between requests; contact via github.com/kaikamppari)")
MAX_AGE = 7 * 24 * 3600
MIN_GAP = 1.5
META_TAGS = {"newcards", "topcards", "highliftcards", "highsynergycards", "gamechangers"}


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def r3(x):
    return None if x is None else round(float(x), 3)


def wait_gap():
    os.makedirs(os.path.dirname(LOCK), exist_ok=True)
    try:
        gap = time.time() - os.path.getmtime(LOCK)
        if gap < MIN_GAP:
            time.sleep(MIN_GAP - gap + random.uniform(0, 0.3))
    except FileNotFoundError:
        pass
    with open(LOCK, "w") as f:
        f.write(str(time.time()))


class NotFound(Exception):
    pass


def get_json(path, tries=6):
    url = HOST + path
    delay = 5.0
    for attempt in range(tries):
        wait_gap()
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=45) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):  # S3-style: unknown pages answer 403
                raise NotFound("HTTP %d" % e.code)
            if e.code == 429 or e.code >= 500:
                ra = e.headers.get("Retry-After")
                wait = float(ra) if ra and ra.isdigit() else delay
                print("  HTTP %d on %s, backing off %.0fs" % (e.code, path, wait), flush=True)
                time.sleep(wait)
                delay = min(delay * 2, 300)
                continue
            raise
        except (urllib.error.URLError, TimeoutError, ValueError) as e:
            print("  network/parse error on %s: %s; retry in %.0fs" % (path, e, delay), flush=True)
            time.sleep(delay)
            delay = min(delay * 2, 300)
    raise RuntimeError("gave up on %s after %d tries" % (path, tries))


def ranking(top, refresh=False):
    """Commander ranking by deck count (EDHREC 'Past 2 Years' list, 100 per page)."""
    os.makedirs(LIST_CACHE, exist_ok=True)
    out, path, page = [], RANK_FIRST, 0
    while path and len(out) < top:
        cp = os.path.join(LIST_CACHE, "page%03d.json" % page)
        if not refresh and os.path.exists(cp) and time.time() - os.path.getmtime(cp) < MAX_AGE:
            with open(cp) as f:
                d = json.load(f)
        else:
            d = get_json(path)
            with open(cp, "w") as f:
                json.dump(d, f)
        if "container" in d:
            cl = d["container"]["json_dict"]["cardlists"][0]
            views, more = cl.get("cardviews", []), cl.get("more")
        else:
            views, more = d.get("cardviews", []), d.get("more")
        for v in views:
            out.append({"rank": v.get("rank"), "name": v.get("name"),
                        "slug": v.get("sanitized") or v.get("slug"),
                        "num_decks": v.get("num_decks"), "is_partner": bool(v.get("is_partner")),
                        "names": v.get("names")})
        path, page = more, page + 1
    return out[:top]


def slim_page(data, slug, entry=None):
    jd = (data.get("container") or {}).get("json_dict") or {}
    lists = jd.get("cardlists")
    if not isinstance(lists, list):
        raise ValueError("no container.json_dict.cardlists (format change?)")
    cmd = jd.get("card") or {}
    by, total = {}, 0
    for cl in lists:
        tag, header = cl.get("tag"), cl.get("header")
        for cv in cl.get("cardviews") or []:
            name = cv.get("name")
            if not name:
                continue
            nd, pd = cv.get("num_decks") or 0, cv.get("potential_decks") or 0
            total = max(total, pd)
            row = by.get(name)
            if row is None or nd > row["num_decks"]:
                keep_cat = row["category"] if row else None
                row = by[name] = {"card": name, "inclusion": r3(nd / pd) if pd else 0.0,
                                  "synergy": r3(cv.get("synergy") or 0), "num_decks": nd,
                                  "potential_decks": pd, "lift": r3(cv.get("lift")),
                                  "category": keep_cat, "_first": (row or {}).get("_first") or header}
            if row["category"] is None and tag not in META_TAGS:
                row["category"] = header
    for row in by.values():
        first = row.pop("_first", None)
        if row["category"] is None:  # only on meta lists (Top Cards, High Lift...)
            row["category"] = first or "Other"
    cards = sorted(by.values(), key=lambda r: (-(r["synergy"] or 0), -r["inclusion"]))
    td = cmd.get("num_decks") or (entry or {}).get("num_decks") or total
    return {"slug": slug, "commander": cmd.get("name") or data.get("header"),
            "color_identity": "".join(cmd.get("color_identity") or []),
            "total_decks": td, "card_count": len(cards), "fetched_at": now_iso(),
            "source": "json.edhrec.com", "cards": cards}


def fresh(path, refresh, since):
    """Fresh = fetched_at inside the file is under 7 days old (mtime only as fallback),
    so committed files stay fresh after a CI checkout."""
    if refresh or not os.path.exists(path):
        return False
    try:
        with open(path) as f:
            fa = json.load(f).get("fetched_at")
        m = datetime.strptime(fa, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp()
    except Exception:
        m = os.path.getmtime(path)
    if since and m < since:
        return False
    return time.time() - m < MAX_AGE


def do_one(slug, entry, refresh, since):
    dest = os.path.join(OUT, slug + ".json")
    if fresh(dest, refresh, since):
        return "cached"
    data = get_json("commanders/%s.json" % slug)
    if "redirect" in data and "container" not in data:
        raise NotFound("redirect -> %s" % data.get("redirect"))
    os.makedirs(RAW, exist_ok=True)
    with gzip.open(os.path.join(RAW, slug + ".json.gz"), "wt") as f:
        json.dump(data, f)
    slim = slim_page(data, slug, entry)
    tmp = dest + ".tmp"
    with open(tmp, "w") as f:
        json.dump(slim, f, separators=(",", ":"))
    os.replace(tmp, dest)
    return "fetched %d cards, %s decks" % (slim["card_count"], slim["total_decks"])


def build_index(rank_rows=None):
    rank_by = {r["slug"]: r for r in (rank_rows or [])}
    old = {}
    ip = os.path.join(BASE, "index.json")
    if os.path.exists(ip):
        with open(ip) as f:
            for r in json.load(f).get("commanders", []):
                old[r["slug"]] = r
    rows = []
    for fn in sorted(os.listdir(OUT)):
        if not fn.endswith(".json"):
            continue
        with open(os.path.join(OUT, fn)) as f:
            d = json.load(f)
        s = d["slug"]
        rk = (rank_by.get(s) or {}).get("rank") or (old.get(s) or {}).get("rank")
        rows.append({"slug": s, "name": d.get("commander"), "color_identity": d.get("color_identity"),
                     "deck_count": d.get("total_decks"), "card_count": d.get("card_count"),
                     "rank": rk, "fetched_at": d.get("fetched_at"),
                     "bytes": os.path.getsize(os.path.join(OUT, fn))})
    rows.sort(key=lambda r: (r["rank"] is None, r["rank"] or 0, r["slug"]))
    with open(ip, "w") as f:
        json.dump({"generated_at": now_iso(), "count": len(rows),
                   "ranking_source": HOST + RANK_FIRST, "commanders": rows}, f, indent=1)
    # commanders.txt: same format as the build's data/edhrec-commanders.txt (one display name per line).
    # Partner pairs are written as "A // B"? No - the build slugifies the whole line, so we write
    # the EDHREC display name, whose slugify() equals the slug for singles. Pairs: see README.
    with open(os.path.join(BASE, "commanders.txt"), "w") as f:
        for r in rows:
            f.write((r["name"] or r["slug"]) + "\n")
    return rows


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--top", type=int, default=300, help="how many commanders by deck count (default 300)")
    ap.add_argument("--start", type=int, default=1, help="first rank to process (for extensions)")
    ap.add_argument("--since", help="ISO date/time; refetch files fetched before it")
    ap.add_argument("--refresh", action="store_true", help="ignore the 7-day cache")
    ap.add_argument("--slug", action="append", help="process only this slug (repeatable)")
    ap.add_argument("--index", action="store_true", help="only rebuild index.json + commanders.txt")
    a = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    since = None
    if a.since:
        since = datetime.fromisoformat(a.since.replace("Z", "+00:00"))
        if since.tzinfo is None:
            since = since.replace(tzinfo=timezone.utc)
        since = since.timestamp()
    if a.index:
        rows = build_index()
        print("index: %d commanders" % len(rows))
        return
    if a.slug:
        todo = [{"slug": s, "rank": None, "name": s} for s in a.slug]
        rank_rows = []
    else:
        rank_rows = ranking(a.top, a.refresh)
        todo = [r for r in rank_rows if (r["rank"] or 0) >= a.start] if a.start > 1 else rank_rows
        print("ranking: %d commanders (ranks %d..%d)" % (len(todo), a.start, a.top), flush=True)
    fails = {}
    if os.path.exists(LOG):
        with open(LOG) as f:
            fails = json.load(f)
    for i, e in enumerate(todo, 1):
        s = e["slug"]
        try:
            msg = do_one(s, e, a.refresh, since)
            fails.pop(s, None)
        except NotFound as ex:
            msg = "NOT FOUND (%s)" % ex
            fails[s] = {"name": e.get("name"), "rank": e.get("rank"), "error": str(ex), "at": now_iso()}
        except Exception as ex:  # keep going; log it
            msg = "FAILED (%s)" % ex
            fails[s] = {"name": e.get("name"), "rank": e.get("rank"), "error": str(ex), "at": now_iso()}
        print("[%d/%d] #%s %s: %s" % (i, len(todo), e.get("rank"), s, msg), flush=True)
        if i % 25 == 0:
            build_index(rank_rows)
            with open(LOG, "w") as f:
                json.dump(fails, f, indent=1)
    with open(LOG, "w") as f:
        json.dump(fails, f, indent=1)
    rows = build_index(rank_rows)
    print("done: %d files in index, %d failures logged" % (len(rows), len(fails)))


if __name__ == "__main__":
    main()
