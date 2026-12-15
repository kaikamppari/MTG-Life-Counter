# edhrec_slim: EDHREC precompute for the Deck Recommender

Scout, Dec 15 2026. Box only. Standard-library Python 3, no installs.

## Files

| Path | What |
|---|---|
| precompute.py | Fetcher. Resumable, cached, polite. |
| edhrec/<slug>.json | One slim file per commander, in the **same format the PR #11 build reads** (drop into the repo's data/edhrec/). |
| index.json | slug, name, color_identity (WUBRG letters), deck_count, card_count, rank, fetched_at, bytes, one row per file. |
| commanders.txt | One EDHREC display name per line, ranked: the same format as the build's data/edhrec-commanders.txt. |
| failures.json | Slugs that 403/404'd or failed after retries ({} = none). |
| cache/lists/ | Cached ranking pages (100 commanders each). |
| cache/raw/<slug>.json.gz | Gzipped raw commander pages, so the slim format can be rebuilt without refetching. **Not for the repo.** |
| run_*.log | Run logs. |

## Usage

    python3 precompute.py --top 300                 # top 300 by deck count
    python3 precompute.py --top 1000 --start 301    # extend
    python3 precompute.py --top 300 --refresh       # ignore cache age
    python3 precompute.py --top 300 --since 2026-12-10   # refetch anything fetched before that date (UTC)
    python3 precompute.py --slug kalamax-the-stormsire   # single slug (repeatable)
    python3 precompute.py --index                   # rebuild index.json and commanders.txt only

A file counts as fresh when the fetched_at inside it is under 7 days old (file mtime is only the fallback). Fresh files are skipped unless --refresh or --since says otherwise, so a killed run picks up where it stopped. Run it under nice -n 19 on a loaded box.

## Sources

- **Ranking:** https://json.edhrec.com/pages/commanders/year.json, EDHREC's "Past 2 Years" commander list sorted by deck count, 100 per page. Later pages come from each page's more field (commanders/year-past2years-1.json, -2, ...). Each entry has rank, name, sanitized (the slug), num_decks, and is_partner/names for pairs.
- **Per commander:** https://json.edhrec.com/pages/commanders/<slug>.json, using container.json_dict.cardlists[].cardviews[] and container.json_dict.card (name, color_identity, num_decks).
- https://json.edhrec.com/pages/commanders.json returns 403 (no such page). Unknown slugs also return **403** (S3-style), not 404.
- Fallback ranking if EDHREC's list endpoint ever changes: Scryfall search is:commander order:edhrec, which gives names only, then slugify them.

## Slim format (build-compatible)

    {"slug":"kalamax-the-stormsire","commander":"Kalamax, the Stormsire","color_identity":"GUR",
     "total_decks":9007,"card_count":249,"fetched_at":"2026-12-15T21:09:15Z","source":"json.edhrec.com",
     "cards":[{"card":"Wilderness Reclamation","inclusion":0.675,"synergy":0.626,"num_decks":6082,
               "potential_decks":9007,"lift":13.696,"category":"Top Cards"}, ...]}

| Field | Meaning |
|---|---|
| total_decks | Decks on EDHREC with this commander (card.num_decks). |
| card | Card name as EDHREC prints it (DFCs show the full "A // B"; the build also matches the front face). |
| inclusion | num_decks / potential_decks, 0–1, 3 decimal places. This is EDHREC's displayed "% of decks". |
| synergy | EDHREC synergy, which is this commander's inclusion minus the card's inclusion across all decks of its colors. It runs from -1 to 1 and can be negative. |
| num_decks | Decks with this commander that run the card. |
| potential_decks | Decks with this commander that could run it, usually total_decks; lower for newer cards. |
| lift | EDHREC lift (how much more likely than baseline). It can be null and is extra; the build ignores it. |
| category | The EDHREC type list the card first appears in (Creatures, Instants, Mana Artifacts, Utility Lands...). If a card only appears in a meta list, this is that list's name (Top Cards, High Lift Cards, New Cards). The build ignores it; for real types, use cards_slim's t. |

If a card shows up in more than one list, the row with the highest num_decks is kept, which matches the build's edhrecFromPage(). Cards are sorted by synergy, high to low. Floats are rounded to 3 places.

### Mapping to the build (PR #11 @ 3b93683)

- recs/ui.js edhrecFor() (lines 49–62) fetches data/edhrec/<slugify(name)>.json, first for the single commander, then for the partner slugs sorted alphabetically and joined with "-". The files here are named with EDHREC's own sanitized slug.
- recs/score.mjs indexData() (around line 145) reads cards[].card / inclusion / synergy. edhrecComponent() and the result metadata (around line 784) read slug, total_decks, card_count and fetched_at. Every key the build uses is present with the same name, so **no mapping is needed**. The extra keys (commander, color_identity, source, category) are ignored.
- scripts/build_recs_data.mjs fetchEdhrec() can stay as it is, or the build can copy edhrec/*.json and commanders.txt (as data/edhrec-commanders.txt) and skip its own EDHREC fetch.
- Rounding: inclusion and synergy are rounded to 3 places (the build's own files are unrounded). The score effect is under 0.001.
- Long keys were kept on purpose (instead of compact c/i/s keys) so the files drop straight in. GitHub Pages gzips on the wire, so the transfer size is about 20–25% of the raw size.

## Limits

- **Only about 200 to 320 cards per commander.** EDHREC pages list the top cards per type list (about 50 creatures, 50 instants and so on). A card missing from the file means **low or unknown inclusion, not zero**. The build already scores missing cards as EDHREC_UNKNOWN (0.30 times popularity), which is right.
- Synergy is relative to the color pool, so low-deck-count commanders give noisy numbers. Consider weighting by total_decks.
- The ranking is EDHREC's "Past 2 Years" list, so long-retired popular commanders may rank lower than they would all-time.
- Partner pairs and backgrounds appear as their own entries (for example "Frodo, Adventurous Hobbit // Sam, Loyal Attendant"). A pair that isn't in the top N won't have a file. Fetch it with --slug a-b, both slugs sorted alphabetically.
- Data is a snapshot. Check fetched_at.

## Politeness

- At least 1.5 s between requests, plus 0 to 0.3 s of jitter, enforced by a shared lock file so parallel runs can't stack up.
- A descriptive User-Agent (KaiDeckRecommender/0.2 ...).
- Exponential backoff on 429 or 5xx (5 s, doubling, capped at 300 s, honoring Retry-After), and up to 6 tries.
- A 7-day cache means a nightly rerun only refetches commanders more than 7 days old, about 1/7 of the set per night.
- One request per commander and no crawl of card pages.

## Example nightly GitHub Action (README only, not committed anywhere)

    # .github/workflows/edhrec-nightly.yml  (example, not created)
    name: EDHREC nightly precompute
    on:
      schedule:
        - cron: "17 8 * * *"     # 08:17 UTC daily (3:17 AM New York time)
      workflow_dispatch:
        inputs:
          top: { description: "How many commanders", default: "1000" }
    permissions:
      contents: write
    concurrency: { group: edhrec-nightly, cancel-in-progress: false }
    jobs:
      precompute:
        runs-on: ubuntu-latest
        timeout-minutes: 120
        steps:
          - uses: actions/checkout@v4
          - uses: actions/setup-python@v5
            with: { python-version: "3.12" }
          - uses: actions/cache@v4          # ranking pages and raw pages only
            with:
              path: tools/edhrec_slim/cache
              key: edhrec-cache-${{ github.run_id }}
              restore-keys: edhrec-cache-
          - name: Seed the slim files from the committed data, so fresh ones are skipped
            run: mkdir -p tools/edhrec_slim/edhrec && cp data/edhrec/*.json tools/edhrec_slim/edhrec/ || true
          - name: Precompute (only commanders more than 7 days old are refetched)
            run: python3 tools/edhrec_slim/precompute.py --top ${{ inputs.top || '1000' }}
          - name: Copy into the site data
            run: |
              cp tools/edhrec_slim/edhrec/*.json data/edhrec/
              cp tools/edhrec_slim/commanders.txt data/edhrec-commanders.txt
          - name: Commit if changed
            run: |
              git config user.name "edhrec-bot"
              git config user.email "edhrec-bot@users.noreply.github.com"
              git add data/edhrec data/edhrec-commanders.txt
              git diff --cached --quiet || git commit -m "EDHREC snapshot $(date -u +%F)"
              git push

Freshness comes from fetched_at inside each file, so committed files stay fresh after a CI checkout. Keep cache/ out of the repo. A full 1000-commander refresh takes about 30 minutes at 1.5 s per request, and nightly runs touch about 1/7 of that.
