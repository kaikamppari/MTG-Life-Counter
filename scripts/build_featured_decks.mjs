/**
 * Build data/featured-decks.json.
 * Hand-checked pairs from recs_core come first. Adds that also appear in the
 * second review are marked extra confident. The rest of that review, the
 * uploaded scorer lists, and this engine's ranking fill the list out to
 * about 75–100 cards.
 */
import { readFileSync, writeFileSync } from "fs";
import { gunzipSync } from "zlib";
import { indexData, parseDeckText, recommend, norm } from "../recs/score.mjs";
import { prepareThemes } from "../recs/themes.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root));
const readJson = (path) => JSON.parse(read(path));
const readGz = (path) => JSON.parse(gunzipSync(read(path)));

const uploads = "/home/ubuntu/.cursor/projects/agent-repos-MTG-Life-Counter/uploads";
const core = JSON.parse(readFileSync(uploads + "/recs_core_e531.json", "utf8"));
const specs = [
  {
    id: "29263611",
    short_name: "Brago",
    bracket: 4,
    paste: "/tmp/brago-paste.txt",
    scorer: uploads + "/scorer_29263611_79f6.json",
    review: uploads + "/brago_29263611_4c53.md",
  },
  {
    id: "28297586",
    short_name: "Phelia",
    bracket: 4,
    paste: "/tmp/phelia-paste.txt",
    scorer: uploads + "/scorer_28297586_a510.json",
    review: uploads + "/phelia_28297586_6cf3.md",
  },
  {
    id: "27761290",
    short_name: "Sisay",
    bracket: 5,
    paste: "/tmp/sisay-paste.txt",
    scorer: uploads + "/scorer_27761290_2c5f.json",
    review: uploads + "/sisay_27761290_eef4.md",
  },
];

function reviewAdds(path) {
  const adds = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (!cells.length || !/^\d+$/.test(cells[0])) continue;
    const clean = (value) => String(value || "").replace(/\*\*/g, "").trim();
    adds.push({
      card: clean(cells[1]),
      role: clean(cells[2]),
      reason: clean(cells[3]),
      cut: clean(cells[6]),
      cut_reason: clean(cells[8]),
    });
  }
  return adds;
}

function neutralText(value) {
  return String(value || "")
    .replace(/as Voynich scored it/g, "as scored")
    .replace(/Voynich's #\d+ cut too/g, "Top cut")
    .replace(/Voynich's #\d+ (?:add|cut)/g, "Hand-checked")
    .replace(/Voted by [^.;]*/g, "Hand-checked")
    .replace(/\bVoynich(?:'s)?\b/g, "the review")
    .replace(/\bClaude\b/g, "the review");
}

function cardView(name, engineCard, extra) {
  const frontName = String(name).split(" // ")[0];
  return {
    name,
    role: extra.role || (engineCard && engineCard.primary_role) || "",
    reason: neutralText(extra.reason || (engineCard && engineCard.reason) || "Fits the deck."),
    suggested_cut: extra.cut || (engineCard && engineCard.suggested_cut) || "",
    cut_reason: neutralText(extra.cut_reason || ""),
    price_usd: extra.price_usd != null ? extra.price_usd : (engineCard && engineCard.price_usd != null ? engineCard.price_usd : (byName.get(norm(name)) || {}).p),
    image_url: (engineCard && engineCard.image_url) || `https://api.scryfall.com/cards/named?format=image&version=normal&exact=${encodeURIComponent(frontName)}`,
    scryfall_uri: (engineCard && engineCard.scryfall_uri) || `https://scryfall.com/search?q=${encodeURIComponent(`!"${frontName}"`)}&unique=cards`,
    hand_checked: !!extra.hand_checked,
    extra_confident: !!extra.extra_confident,
    source: extra.source,
  };
}

const dbBase = {
  cards: readGz("data/cards_slim.json.gz"),
  combos: readGz("data/combos_slim.json.gz"),
  pairs: readGz("data/pairs.json.gz"),
  block2: readGz("data/block2.json.gz"),
  staples: readJson("data/edhrec-staples.json"),
  gameChangers: readJson("data/game_changers.json"),
  fastMana: readJson("data/fast_mana.json"),
  banned: readJson("data/banned.json"),
  meta: readJson("data/recs-meta.json"),
  themes: prepareThemes(readJson("data/themes.json")),
  creatureTypes: readJson("data/creature-types.json"),
  traps: readJson("data/trap_index.json"),
};
const byName = new Map(dbBase.cards.map((card) => [norm(card.n), card]));

function legal(name, identity, inDeck, banned, infinite, excluded) {
  const key = norm(name);
  if (!key || inDeck.has(key)) return false;
  if (infinite.has(key) || excluded.has(key) || banned.has(key)) return false;
  const card = byName.get(key);
  if (card && [...(card.ci || "")].some((ch) => !identity.has(ch))) return false;
  return true;
}

const decks = [];
for (const spec of specs) {
  const curated = core[spec.id];
  const review = reviewAdds(spec.review);
  const reviewBy = new Map(review.map((row) => [norm(row.card), row]));
  const scorer = JSON.parse(readFileSync(spec.scorer, "utf8"));
  const parsed = parseDeckText(readFileSync(spec.paste, "utf8"));
  const deck = {
    id: spec.id,
    name: curated.deck || spec.short_name,
    commanders: parsed.commanders.map((row) => row.name),
    cards: parsed.cards,
    maybeboard: parsed.maybeboard.map((row) => row.name),
    sideboard: parsed.sideboard.map((row) => row.name),
  };
  let edhrec = null;
  const slug = norm(deck.commanders[0]).replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  try { edhrec = readJson("data/edhrec/" + slug + ".json"); } catch (err) { edhrec = null; }
  const db = indexData({ ...dbBase, edhrec });
  const engine = recommend(deck, db, { bracket: spec.bracket, top: 120, cuts: 5 });
  const engineBy = new Map(engine.recommendations.map((card) => [norm(card.name), card]));
  const inDeck = new Set();
  for (const name of deck.commanders.concat(deck.cards.map((row) => row.name), deck.maybeboard, deck.sideboard)) {
    inDeck.add(norm(name));
  }
  const identity = new Set(engine.deck.color_identity || []);
  const banned = new Set((readJson("data/banned.json").cards || []).map(norm));
  const infinite = new Set();
  for (const [name, rows] of Object.entries(scorer.block2.new_with_add || {})) {
    if ((rows || []).some((row) => (row.flags || 0) & 1)) infinite.add(norm(name));
  }
  const excluded = new Set((engine.excluded_by_bracket_check || []).map((row) => norm(row.name)));
  const ok = (name) => legal(name, identity, inDeck, banned, infinite, excluded);
  const chosen = [];
  const seen = new Set();
  function push(name, extra) {
    const key = norm(name);
    if (!key || seen.has(key) || !ok(name)) return;
    seen.add(key);
    chosen.push(cardView(name, engineBy.get(key), extra));
  }
  for (const add of curated.adds || []) {
    const also = reviewBy.get(norm(add.card));
    push(add.card, {
      role: add.role,
      reason: add.reason,
      cut: add.cut,
      cut_reason: add.cut_reason,
      price_usd: add.price,
      hand_checked: true,
      extra_confident: !!also,
      source: also ? "both-reviews" : "recs-core",
    });
  }
  for (const add of review) {
    push(add.card, {
      role: add.role,
      reason: add.reason,
      cut: add.cut,
      cut_reason: add.cut_reason,
      hand_checked: false,
      extra_confident: false,
      source: "second-review",
    });
  }
  const pool = [];
  for (const card of scorer.recommendations || []) {
    pool.push({ name: card.name, scorer: card.rank || 999, engine: engineBy.has(norm(card.name)) ? engineBy.get(norm(card.name)).rank : 999, reason: card.reason, role: (card.roles || [])[0] || "" });
  }
  for (const card of engine.recommendations) {
    if (!pool.some((row) => norm(row.name) === norm(card.name))) {
      pool.push({ name: card.name, scorer: 999, engine: card.rank, reason: card.reason, role: card.primary_role });
    }
  }
  pool.sort((a, b) => Math.min(a.scorer, a.engine) - Math.min(b.scorer, b.engine) || a.engine - b.engine || a.scorer - b.scorer);
  for (const row of pool) {
    if (chosen.length >= 100) break;
    push(row.name, { role: row.role, reason: row.reason, source: row.scorer < 999 && row.engine < 999 ? "scorer+engine" : row.scorer < 999 ? "scorer" : "engine" });
  }
  const recs = chosen.slice(0, 100).map((card, index) => ({
    ...card,
    rank: index + 1,
    tier: card.hand_checked || index < 15 ? "top" : index < 40 ? "strong" : "look",
  }));
  decks.push({
    id: spec.id,
    name: curated.deck || spec.short_name,
    short_name: spec.short_name,
    commander: curated.commander,
    url: curated.url,
    bracket: spec.bracket,
    bracket_note: neutralText(curated.bracket_note || ""),
    plan: neutralText(curated.plan || ""),
    judgment: "judgment, not test-proven",
    recs,
  });
  console.log(spec.short_name, recs.length, "extra", recs.filter((card) => card.extra_confident).length, "hand", recs.filter((card) => card.hand_checked).length);
}

writeFileSync(new URL("../data/featured-decks.json", import.meta.url), JSON.stringify({
  judgment: "judgment, not test-proven",
  decks,
}, null, 1));
