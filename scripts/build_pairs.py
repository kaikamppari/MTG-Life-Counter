#!/usr/bin/env python3
"""Build a slim, browser-loadable list of winning 2- and 3-card Commander combos
from Commander Spellbook's bulk variants export.

Idempotent and unattended: same input -> byte-identical output (no build timestamps).
Paths come from arguments or environment variables only.

  pip install ijson
  python build_pairs.py --out-dir data/                    # downloads variants.json to a temp file
  python build_pairs.py --input variants.json --out-dir data/

Env equivalents: PAIRS_INPUT, PAIRS_OUT_DIR, PAIRS_URL, PAIRS_MIN_POP_2, PAIRS_MIN_POP_3.
"""
import argparse, gzip, json, os, re, shutil, sys, tempfile, urllib.request
from collections import Counter

DEFAULT_URL = "https://json.commanderspellbook.com/variants.json"

# ---- Win criteria ---------------------------------------------------------
# A variant is kept if ANY feature it produces is in WIN_FEATURES or matches WIN_REGEX.
# Single-opponent outcomes ("Target opponent loses the game", "... to one opponent",
# "... for target opponent") are NOT wins in multiplayer and are excluded unless the
# same variant also produces a full win.  Value loops, infinite mana/tokens/storm/draw
# on their own, "Lock", self-mill, "for all players" (kills you too) and "Draw the game"
# are excluded.
WIN_FEATURES = {
    # damage / life loss to every opponent
    "Infinite damage": "dmg", "Near-infinite damage": "dmg", "Near-infinite damage to any target": "dmg",
    "Infinite damage to most opponents": "dmg", "Near-infinite damage to most opponents": "dmg",
    "Infinite lifeloss": "life", "Near-infinite lifeloss": "life",
    "Infinite lifeloss for any number of opponents": "life",
    # combat
    "Infinite combat damage": "combat", "Near-infinite combat damage": "combat",
    "Infinite combat phases": "combat", "Near-infinite combat phases": "combat",
    "Infinite creature tokens with haste": "combat", "Near-infinite creature tokens with haste": "combat",
    "Infinite copies of creatures you control with haste": "combat",
    "Infinite copies of most creatures you control with haste": "combat",
    "Infinite token copies of each other creature you control with haste": "combat",
    "Infinite token copies of Elementals you control with haste": "combat",
    "Infinite creature copies of artifacts you control with haste": "combat",
    "Infinite tapped creature tokens that are attacking": "combat",
    "Near-infinite creature tokens that are tapped and attacking": "combat",
    # turns
    "Infinite turns": "turns", "Near-infinite turns": "turns", "Infinite turns after one turn cycle": "turns",
    # mill / deck-out of every opponent
    "Infinite mill": "mill", "Near-infinite mill": "mill",
    "Exile each opponent's library": "mill",
    "Exile each opponent's library with the ability to play the exiled cards until end of turn": "mill",
    "Skip all your future turns, causing your opponents to eventually draw from an empty library and lose the game": "mill",
}
WIN_REGEX = [
    (re.compile(r"^Win the game\b"), "win"),
    (re.compile(r"^Each opponent loses the game$|^Each opponent loses the game at "), "lose"),
    (re.compile(r"^Up to three target opponents lose the game$"), "lose"),
]
SHORT = [(r"^Near-infinite ", "~inf "), (r"^Infinite ", "inf "), (r"^Infinitely ", "inf "),
         (r" until end of turn", " (EOT)"), (r"creature tokens", "tokens"), (r"Each opponent loses the game", "Opponents lose")]
OK_STATUSES = {"OK", "E"}   # E = Spellbook "example" variants, also public


def win_kind(feature):
    if feature in WIN_FEATURES:
        return WIN_FEATURES[feature]
    for rx, k in WIN_REGEX:
        if rx.search(feature):
            return k
    return None


def shorten(feature):
    s = feature
    for a, b in SHORT:
        s = re.sub(a, b, s)
    return s


def download(url, dest):
    req = urllib.request.Request(url, headers={"User-Agent": "deck-recs-build-pairs/1.0"})
    with urllib.request.urlopen(req, timeout=600) as r, open(dest, "wb") as f:
        shutil.copyfileobj(r, f, 1 << 20)


def atomic_write(path, data: bytes):
    d = os.path.dirname(os.path.abspath(path))
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".tmp_")
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


SINGLE_OPPONENT = re.compile(
    r"target opponent loses the game|to one opponent|for target opponent|for one opponent|to target opponent",
    re.I,
)


def template_name(req):
    template = req.get("template") or {}
    return template.get("name") or template.get("description") or ""


def block2_flags(features, requires):
    feats = [f for f in features if f]
    infinite = [f for f in feats if re.search(r"infinit", f, re.I)]
    flags = 0
    if infinite:
        flags |= 1
        if all(re.match(r"near-infinite", f, re.I) for f in infinite):
            flags |= 2
    wins = [(f, win_kind(f)) for f in feats]
    wins = [f for f, k in wins if k]
    if wins:
        flags |= 4
    elif any(SINGLE_OPPONENT.search(f) for f in feats):
        flags |= 8
    if requires:
        flags |= 16
    if any(f.strip().lower() == "lock" or f.strip().lower().startswith("lock ") for f in feats):
        flags |= 32
    return flags, wins


def block2_result(features, wins):
    infinite = [f for f in features if re.search(r"infinit", f, re.I)]
    single = [f for f in features if SINGLE_OPPONENT.search(f)]
    ordered = []
    for group in (wins, single, infinite):
        for feature in group:
            if feature not in ordered:
                ordered.append(feature)
    return "; ".join(dict.fromkeys(shorten(feature) for feature in ordered[:2]))


def write_block2(src, meta, out_dir):
    import ijson
    kept = []
    with open(src, "rb") as f:
        for v in ijson.items(f, "variants.item"):
            if v.get("status") not in OK_STATUSES:
                continue
            if not (v.get("legalities") or {}).get("commander"):
                continue
            if v.get("spoiler"):
                continue
            uses = v.get("uses") or []
            if len(uses) != 2 or any((u.get("quantity") or 1) != 1 for u in uses):
                continue
            features = [p["feature"]["name"] for p in v.get("produces") or [] if p.get("feature")]
            requires = v.get("requires") or []
            flags, wins = block2_flags(features, requires)
            cards = [(u["card"]["name"], u["card"].get("oracleId") or "") for u in uses]
            req = " + ".join(dict.fromkeys(name for name in (template_name(r) for r in requires) if name))
            kept.append((int(v.get("popularity") or 0), str(v["id"]), cards, block2_result(features, wins), flags, req))
    kept.sort(key=lambda row: (-row[0], row[1]))
    allc = {}
    for _, _, cards, _, _, _ in kept:
        for name, oid in cards:
            allc[oid or name] = (name, oid)
    card_idx = {}
    cards_tbl = []
    for i, key in enumerate(sorted(allc, key=lambda k: (allc[k][0], allc[k][1]))):
        card_idx[key] = i
        cards_tbl.append([allc[key][0], allc[key][1]])
    rows = []
    for _, vid, cards, result, flags, req in kept:
        ia, ib = [card_idx[oid or name] for name, oid in cards]
        if ia > ib:
            ia, ib = ib, ia
        rows.append([ia, ib, result, flags, vid, req])
    n = lambda bit: sum(1 for row in rows if row[3] & bit)
    out = {
        "v": 1,
        "source": meta,
        "filters": {"statuses": sorted(OK_STATUSES), "commander_legal": True, "cards": 2,
                    "popularity_floor": None, "requires_templates": "kept, named in req"},
        "flag_bits": {"infinite": 1, "near_infinite_only": 2, "wins": 4, "single_opponent_kill": 8,
                      "needs_template": 16, "lock": 32},
        "counts": {"cards": len(cards_tbl), "rows": len(rows), "infinite": n(1), "near_infinite_only": n(2),
                   "wins": n(4), "single_opponent_kill": n(8), "needs_template": n(16), "lock": n(32),
                   "not_infinite": sum(1 for row in rows if (row[3] & 1) == 0)},
        "card_cols": ["name", "oracle_id"],
        "row_cols": ["card_a", "card_b", "result", "flags", "id", "req"],
        "cards": cards_tbl,
        "rows": rows,
    }
    raw = json.dumps(out, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    atomic_write(os.path.join(out_dir, "block2.json"), raw)
    atomic_write(os.path.join(out_dir, "block2.json.gz"), gzip.compress(raw, 9, mtime=0))
    return out["counts"]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--input", default=os.environ.get("PAIRS_INPUT"), help="local variants.json (downloaded if absent)")
    ap.add_argument("--url", default=os.environ.get("PAIRS_URL", DEFAULT_URL))
    ap.add_argument("--out-dir", default=os.environ.get("PAIRS_OUT_DIR", "."))
    ap.add_argument("--min-pop-2", type=int, default=int(os.environ.get("PAIRS_MIN_POP_2", 10)))
    ap.add_argument("--min-pop-3", type=int, default=int(os.environ.get("PAIRS_MIN_POP_3", 500)))
    ap.add_argument("--block2", action="store_true", default=os.environ.get("PAIRS_BLOCK2") == "1",
                    help="also write block2.json, the Bracket block tier")
    ap.add_argument("--stats", help="optional path for a JSON filter report")
    a = ap.parse_args()
    try:
        import ijson
    except ImportError:
        sys.exit("ijson is required: pip install ijson")

    tmpdir = None
    src = a.input
    if not src or not os.path.exists(src):
        tmpdir = tempfile.mkdtemp(prefix="cspb_")
        src = os.path.join(tmpdir, "variants.json")
        print(f"downloading {a.url} ...", file=sys.stderr)
        download(a.url, src)

    meta = {"url": a.url}
    with open(src, "rb") as f:
        for prefix, event, value in ijson.parse(f):
            if prefix in ("timestamp", "version"):
                meta[prefix] = value
            if prefix == "variants":
                break

    drop = Counter()
    kept = []
    with open(src, "rb") as f:
        for v in ijson.items(f, "variants.item"):
            drop["total"] += 1
            if v.get("status") not in OK_STATUSES:
                drop["status_not_ok"] += 1; continue
            if not (v.get("legalities") or {}).get("commander"):
                drop["not_commander_legal"] += 1; continue
            if v.get("spoiler"):
                drop["spoiler"] += 1; continue
            uses = v.get("uses") or []
            if not 2 <= len(uses) <= 3 or any((u.get("quantity") or 1) != 1 for u in uses):
                drop["not_2_or_3_cards"] += 1; continue
            if v.get("requires"):
                drop["has_requires_template"] += 1; continue
            feats = [p["feature"]["name"] for p in v.get("produces") or []]
            wins = [(fe, win_kind(fe)) for fe in feats]
            wins = [(fe, k) for fe, k in wins if k]
            if not wins:
                drop["no_win_result"] += 1; continue
            pop = int(v.get("popularity") or 0)
            n = len(uses)
            if pop < (a.min_pop_2 if n == 2 else a.min_pop_3):
                drop[f"below_pop_{n}card"] += 1; continue
            cards = [(u["card"]["name"], u["card"].get("oracleId") or "", bool(u.get("mustBeCommander"))) for u in uses]
            kept.append((v["id"], cards, wins, pop, v.get("identity") or "C", v.get("bracketTag") or ""))

    # deterministic ordering: popularity desc, then id
    kept.sort(key=lambda r: (-r[3], r[0]))
    card_idx, cards_tbl = {}, []
    # card table sorted by name for stable diffs
    allc = {}
    for r in kept:
        for name, oid, _ in r[1]:
            allc[oid or name] = (name, oid)
    for i, key in enumerate(sorted(allc, key=lambda k: (allc[k][0], allc[k][1]))):
        card_idx[key] = i
        cards_tbl.append([allc[key][0], allc[key][1]])

    combos = []
    for vid, cards, wins, pop, ident, btag in kept:
        idxs = [card_idx[oid or name] for name, oid, _ in cards]
        cmd = [card_idx[oid or name] for name, oid, m in cards if m]
        kinds = sorted({k for _, k in wins})
        res = "; ".join(dict.fromkeys(shorten(fe) for fe, _ in wins[:2]))
        combos.append([vid, idxs, res, pop, ident, ",".join(kinds), btag, cmd])

    n2 = sum(1 for c in combos if len(c[1]) == 2)
    out = {
        "v": 1,
        "source": meta,
        "filters": {"min_pop_2": a.min_pop_2, "min_pop_3": a.min_pop_3, "statuses": sorted(OK_STATUSES),
                    "commander_legal": True, "requires_templates": "excluded"},
        "counts": {"cards": len(cards_tbl), "combos": len(combos), "two_card": n2, "three_card": len(combos) - n2},
        "card_cols": ["name", "oracle_id"],
        "combo_cols": ["id", "cards", "result", "popularity", "identity", "kinds", "bracket_tag", "must_be_commander"],
        "cards": cards_tbl,
        "combos": combos,
    }
    os.makedirs(a.out_dir, exist_ok=True)
    raw = json.dumps(out, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    atomic_write(os.path.join(a.out_dir, "pairs.json"), raw)
    atomic_write(os.path.join(a.out_dir, "pairs.json.gz"), gzip.compress(raw, 9, mtime=0))
    report = {"dropped": dict(drop), **out["counts"], "source": meta,
              "bytes_raw": len(raw), "bytes_gz": os.path.getsize(os.path.join(a.out_dir, "pairs.json.gz"))}
    if a.stats:
        atomic_write(a.stats, json.dumps(report, indent=1).encode())
    if a.block2:
        report["block2"] = write_block2(src, meta, a.out_dir)
    print(json.dumps(report, indent=1))
    if tmpdir:
        shutil.rmtree(tmpdir, ignore_errors=True)


if __name__ == "__main__":
    main()
