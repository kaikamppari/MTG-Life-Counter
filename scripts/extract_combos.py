#!/usr/bin/env python3
"""Stream Commander Spellbook variants.json.gz into a slim combo list.

Keeps commander-legal combos with no template requirements:
  * every 2-card combo (Bracket 3 bars all of them, not only infinites)
  * 3-card combos whose result text is infinite or a win, for tutor loops

Output is a JSON array of [cards, produces, popularity, id].
"""
import gzip
import json
import sys

import ijson

STRONG = ("infinite", "win the game", "lose the game")


def produces_of(variant):
    out = []
    for item in variant.get("produces") or []:
        if isinstance(item, str):
            name = item.strip()
        else:
            feature = item.get("feature") or {}
            name = feature.get("name") or item.get("name") or ""
        if name:
            out.append(name)
    return out


def strong(produces):
    blob = " | ".join(produces).lower()
    return any(word in blob for word in STRONG)


def main():
    src = sys.argv[1]
    dst = sys.argv[2]
    kept = []
    seen = 0
    with gzip.open(src, "rb") as handle:
        for variant in ijson.items(handle, "variants.item"):
            seen += 1
            if variant.get("status") not in (None, "OK"):
                continue
            legal = variant.get("legalities") or {}
            if isinstance(legal, dict) and legal.get("commander") is False:
                continue
            reqs = variant.get("requires") or []
            uses = variant.get("uses") or []
            # A named pair plus a generic outlet (sac outlet, mana rock) still
            # blocks at Bracket 3. Other template combos are left out.
            if reqs and not (len(uses) == 2 and strong(produces_of(variant))):
                continue
            if not 2 <= len(uses) <= 3:
                continue
            names = []
            for use in uses:
                card = use.get("card") or {}
                name = card.get("name")
                if not name:
                    names = []
                    break
                names.append(name)
            if len(names) != len(uses):
                continue
            produces = produces_of(variant)
            if len(names) == 3 and not strong(produces):
                continue
            kept.append([
                names,
                produces[:2],
                variant.get("popularity") or 0,
                variant.get("id"),
            ])
    kept.sort(key=lambda row: -(row[2] or 0))
    with open(dst, "w", encoding="utf-8") as out:
        json.dump(kept, out, separators=(",", ":"), ensure_ascii=False)
    print(f"scanned {seen} variants, kept {len(kept)}", file=sys.stderr)


if __name__ == "__main__":
    main()
