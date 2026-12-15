#!/usr/bin/env python3
"""Staple breadth from the committed EDHREC pages.

A card is a staple when it shows up on at least 45% of the saved commander
pages that can play its colors. Absence from one commander's short page is
not used here. Writes data/edhrec-staples.json.
"""
import gzip
import json
import unicodedata
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIN_POOL = 15
MIN_LISTINGS = 8
MIN_BREADTH = 0.45


def norm(value):
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    return " ".join(text.lower().replace("\u2019", "'").split())


def can_play(deck_colors, card_colors):
    return all(ch in deck_colors for ch in card_colors)


def main():
    cards = json.loads(gzip.open(ROOT / "data/cards_slim.json.gz", "rb").read())
    colors_of = {card["n"]: card.get("ci") or "" for card in cards}
    pages = []
    for path in (ROOT / "data/edhrec").glob("*.json"):
        if path.name == "index.json":
            continue
        page = json.loads(path.read_text())
        if page.get("color_identity"):
            pages.append(page)
    pools = {}

    def pool_size(card_colors):
        if card_colors not in pools:
            pools[card_colors] = sum(1 for page in pages if can_play(page["color_identity"], card_colors))
        return pools[card_colors]

    totals = defaultdict(lambda: [0, 0.0, ""])
    for page in pages:
        deck_colors = page["color_identity"]
        for row in page.get("cards") or []:
            colors = colors_of.get(row.get("card"))
            if colors is None or not can_play(deck_colors, colors):
                continue
            bucket = totals[row["card"]]
            bucket[0] += 1
            bucket[1] += row.get("inclusion") or 0
            bucket[2] = colors
    staples = {}
    for name, (count, inclusion_sum, colors) in totals.items():
        pool = pool_size(colors)
        if pool < MIN_POOL or count < MIN_LISTINGS:
            continue
        breadth = count / pool
        if breadth < MIN_BREADTH:
            continue
        staples[norm(name)] = {
            "breadth": round(breadth, 3),
            "mean": round(inclusion_sum / count, 3),
            "n": count,
        }
    out = {
        "v": 1,
        "min_breadth": MIN_BREADTH,
        "commanders": len(pages),
        "cards": staples,
    }
    dest = ROOT / "data/edhrec-staples.json"
    dest.write_text(json.dumps(out, separators=(",", ":")))
    print("staples", len(staples), "from", len(pages), "commanders")


if __name__ == "__main__":
    main()
