#!/usr/bin/env node
/**
 * Build the static files the deck recommender loads in the browser.
 *
 *   node scripts/build_recs_data.mjs
 *
 * Reads (downloaded if missing):
 *   Scryfall oracle-cards JSONL.gz
 *   Scryfall oracle-tags JSONL.gz
 *   Commander Spellbook variants.json.gz  -> scripts/extract_combos.py
 *   json.edhrec.com for each name in data/edhrec-commanders.txt
 *
 * Writes:
 *   data/cards_slim.json.gz
 *   data/combos_slim.json.gz
 *   data/edhrec/<slug>.json
 *   data/recs-meta.json
 *
 * One EDHREC request per commander on the list. No crawl.
 */
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createGunzip, gzipSync } from "node:zlib";
import { createInterface } from "node:readline";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tagRoles } from "../recs/role_rules_engine.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "data");
const CACHE = process.env.RECS_CACHE || "/tmp/recs-src";
const UA = "KaiDeckRecommender/0.1 (personal hobby tool; static snapshot)";

const ORACLE_URL = process.env.RECS_ORACLE_URL || "https://data.scryfall.io/oracle-cards/oracle-cards-20261215100159.jsonl.gz";
const TAGS_URL = process.env.RECS_TAGS_URL || "https://data.scryfall.io/oracle-tags/oracle-tags-20261215100031.jsonl.gz";
const SPELL_URL = process.env.RECS_SPELL_URL || "https://json.commanderspellbook.com/variants.json.gz";

const rules = JSON.parse(readFileSync(join(DATA, "role_rules.json"), "utf8"));
const gameChangers = JSON.parse(readFileSync(join(DATA, "game_changers.json"), "utf8"));

const WUBRG = "WUBRG";
const SKIP_LAYOUT = new Set(["token", "double_faced_token", "art_series", "emblem", "vanguard", "scheme", "planar"]);

function norm(s) {
  return String(s || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\u2019/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}
function front(s) {
  return String(s || "").split(" // ")[0].trim();
}
function slugify(name) {
  return norm(name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

const gcNames = new Set();
for (const card of gameChangers.cards) {
  gcNames.add(norm(card.name));
  gcNames.add(norm(front(card.name)));
}
for (const [alias, canonical] of Object.entries(gameChangers.aliases || {})) {
  gcNames.add(norm(alias));
  gcNames.add(norm(front(alias)));
  gcNames.add(norm(canonical));
}

const MECH = [
  ["spell_copy", /copy (target|that|it|the|a|an|each)[^.]{0,40}(instant|sorcery|spell)|copy (target )?(instant|sorcery)|\bstorm\b|\bcascade\b|\bcopy of (it|that spell)/i],
  ["spell_cast_trigger", /whenever you cast|magecraft|whenever you cast or copy|prowess/i],
  ["cost_reduction", /spells? (you cast )?costs? \{?\d?\}? ?less|costs? \{\d\} less to cast|cost reduc/i],
  ["impulse", /exile the top[^.]{0,60}(you may (play|cast))|you may (play|cast)[^.]{0,40}(this turn|until)/i],
  ["untap", /untap (up to )?(three|two|target|all|a|that|each)/i],
  ["extra_turn", /extra turn/i],
  ["etb", /when(ever)? [^.]{0,30}enters( the battlefield)?/i],
  ["blink", /exile (target|another|up to)[^.]{0,60}(then )?return[^.]{0,40}(to the battlefield|under)/i],
  ["sacrifice", /sacrifice (a|an|another|target|two|x)/i],
  ["counters", /\+1\/\+1 counter/i],
  ["tokens", /create[s]? [^.]{0,40}token/i],
  ["graveyard", /from (your|a|any) graveyard|in (your|a) graveyard|mill/i],
  ["landfall", /landfall|whenever a land enters|put a land card|additional land/i],
  ["artifact_matters", /artifact (you control|spell)|whenever you cast an artifact|treasure/i],
  ["enchantment_matters", /enchantment (you control|spell)|constellation|aura/i],
  ["lifegain", /you gain [^.]{0,15}life|gain life|lifelink/i],
  ["burn_drain", /deals? \d+ damage to (any target|each opponent|target (player|opponent))|each opponent loses/i],
  ["discard_loot", /discard (a|two|three|x|your)|then discard|rummage/i],
  ["mana_double", /adds? an additional|twice that much|doubles? (the|all) mana|untap target land/i],
  ["flash", /\bflash\b/i],
  ["counterspell_m", /counter target (spell|noncreature|instant|activated)/i],
  ["haste_attack", /\bhaste\b|whenever [^.]{0,30}attacks/i],
  ["mill_self", /look at the top|reveal the top|scry|surveil/i],
  ["big_creatures", /trample|power (is )?(\d+ )?or greater|power \d+ or greater/i],
  ["gives_vigilance", /gains? vigilance|have vigilance|creatures you control[^.]{0,40}vigilance/i],
  ["tap_creature", /tap (an untapped creature|another target creature|target creature you control)/i],
  ["mld", /destroy all lands|each player sacrifices [^.]{0,20}lands|nonbasic lands are mountains|can't untap more than one land|nonbasic lands don't untap/i],
  ["symmetric_wipe", /destroy all creatures|exile all creatures|damage to each creature|all creatures get -|each creature gets -|deals? \d+ damage to each creature/i],
  ["death_trigger", /creature dying|whenever (?:a|another|one or more) creatures? (?:you control )?dies|when(?:ever)? [^.]{0,40} dies/i],
  ["auras", /enchanted creature/i],
  ["equipment", /equipped creature/i],
];
const TYPE_MECH = {
  is_instant: "Instant",
  is_sorcery: "Sorcery",
  is_artifact: "Artifact",
  is_enchantment: "Enchantment",
  is_creature: "Creature",
  is_planeswalker: "Planeswalker",
};

function oracleText(card) {
  if (card.oracle_text) return card.oracle_text;
  const faces = card.card_faces || [];
  if (!faces.length) return "";
  return faces.map((face) => face.oracle_text || "").join("\n//\n");
}
function typeLine(card) {
  if (card.type_line) return card.type_line;
  const faces = card.card_faces || [];
  if (!faces.length) return "";
  return faces.map((face) => face.type_line || "").join(" // ");
}
function subtypes(tl) {
  const side = String(tl || "").split(" // ")[0];
  if (!side.includes(" — ")) return [];
  return side.split(" — ")[1].split(/\s+/).filter((word) => word && word !== "—");
}
function mechanics(card) {
  const text = norm(oracleText(card)).replace(norm(front(card.name)), "~");
  const out = [];
  for (const [id, rx] of MECH) {
    if (rx.test(text)) out.push(id);
  }
  const frontType = typeLine(card).split(" — ")[0];
  for (const [id, word] of Object.entries(TYPE_MECH)) {
    if (frontType.includes(word)) out.push(id);
  }
  return out;
}
function refineRoles(tagged, text, tl) {
  const bare = String(text || "").replace(/\([^)]*\)/g, "");
  const roles = new Set((tagged.roles || []).filter((role) => role !== "other"));
  if (/\bstorm\b/i.test(bare)) {
    roles.delete("copy");
    roles.add("storm");
  }
  if (/\bcreates? [^.]{0,50}token/i.test(bare)) roles.add("token_maker");
  const auraPump = /Aura/.test(tl) && /enchanted creature (?:gets|has|gains)/i.test(bare);
  const equipPump = /Equipment/.test(tl) && /equipped creature (?:gets|has|gains)/i.test(bare);
  if (auraPump || equipPump) {
    roles.delete("protection");
    roles.add("voltron_wincon");
  }
  if (/double the power of target creature|double target creature's power/i.test(bare)) roles.add("voltron_wincon");
  if (/create[s]? [^.]{0,40}treasure/i.test(bare) && !/\{t\}: add|add \{/i.test(bare)) roles.delete("ramp");
  if (/spells (?:you cast )?cost \{/i.test(bare) && !/\{t\}: add/i.test(bare)) roles.delete("ramp");
  const order = ["counterspell", "tutor", "wipe", "removal", "protection", "copy", "storm", "token_maker", "voltron_wincon", "wincon", "payoff", "ramp", "draw", "land"];
  let primary = tagged.role;
  if (!roles.has(primary)) primary = order.find((role) => roles.has(role)) || "other";
  if (primary === "land" && !roles.has("land") && /\bLand\b/.test(tl.split(" // ")[0])) {
    roles.add("land");
    primary = "land";
  }
  return { r: [...roles], pr: primary || "other" };
}

function ciString(card) {
  const set = new Set(card.color_identity || []);
  return [...WUBRG].filter((c) => set.has(c)).join("");
}

async function linesOf(path) {
  const rl = createInterface({ input: createReadStream(path).pipe(createGunzip()), crlfDelay: Infinity });
  return rl;
}

async function ensure(url, file) {
  if (existsSync(file)) return;
  mkdirSync(CACHE, { recursive: true });
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!res.ok) throw new Error(`Download failed ${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(file, buf);
}

function loadTags(path) {
  return new Promise((resolve, reject) => {
    const map = new Map();
    const rl = createInterface({ input: createReadStream(path).pipe(createGunzip()), crlfDelay: Infinity });
    rl.on("line", (line) => {
      if (!line) return;
      const tag = JSON.parse(line);
      const label = tag.label;
      if (!label || tag.type !== "oracle") return;
      for (const hit of tag.taggings || []) {
        const id = hit.oracle_id;
        if (!id) continue;
        let list = map.get(id);
        if (!list) {
          list = [];
          map.set(id, list);
        }
        list.push(label);
      }
    });
    rl.on("close", () => resolve(map));
    rl.on("error", reject);
  });
}

function edhrecFromPage(page, slug) {
  const lists = page?.container?.json_dict?.cardlists || [];
  const by = new Map();
  let total = 0;
  for (const list of lists) {
    for (const card of list.cardviews || []) {
      const name = card.name;
      if (!name) continue;
      const potential = card.potential_decks || 0;
      if (potential > total) total = potential;
      const prev = by.get(name);
      const row = {
        card: name,
        inclusion: potential ? (card.num_decks || 0) / potential : 0,
        synergy: card.synergy || 0,
        num_decks: card.num_decks || 0,
        potential_decks: potential,
        lift: card.lift == null ? null : card.lift,
      };
      if (!prev || row.num_decks > prev.num_decks) by.set(name, row);
    }
  }
  return {
    slug,
    total_decks: total,
    card_count: by.size,
    fetched_at: new Date().toISOString(),
    cards: [...by.values()],
  };
}

async function fetchEdhrec() {
  const listPath = join(DATA, "edhrec-commanders.txt");
  const names = readFileSync(listPath, "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const dir = join(DATA, "edhrec");
  mkdirSync(dir, { recursive: true });
  for (const name of names) {
    const slug = slugify(name);
    const dest = join(dir, slug + ".json");
    const url = `https://json.edhrec.com/pages/commanders/${slug}.json`;
    const res = await fetch(url, { headers: { "User-Agent": UA } });
    if (!res.ok) {
      console.warn(`EDHREC ${res.status} for ${name} (${slug}). Keeping any file already there.`);
      continue;
    }
    const page = await res.json();
    const slim = edhrecFromPage(page, slug);
    writeFileSync(dest, JSON.stringify(slim));
    console.log(`EDHREC ${name}: ${slim.card_count} cards, ${slim.total_decks} decks`);
  }
}

async function buildCards(tagMap) {
  const cardsPath = join(CACHE, "oracle-cards.jsonl.gz");
  const rl = await linesOf(cardsPath);
  const cards = [];
  let seen = 0;
  for await (const line of rl) {
    if (!line) continue;
    seen++;
    const card = JSON.parse(line);
    if (SKIP_LAYOUT.has(card.layout)) continue;
    if ((card.legalities || {}).commander === "not_legal") continue;
    const games = card.games || [];
    if (games.length && !games.includes("paper")) continue;
    const name = card.name;
    const tl = typeLine(card);
    const text = oracleText(card);
    const tagged = tagRoles(rules, { oracle_text: text, type_line: tl }, tagMap.get(card.oracle_id) || [], [], false);
    const refined = refineRoles(tagged, text, tl);
    const roles = refined.r;
    const scryGc = !!card.game_changer;
    const ourGc = gcNames.has(norm(name)) || gcNames.has(norm(front(name)));
    const row = {
      n: name,
      c: card.mana_cost || (card.card_faces && card.card_faces[0] && card.card_faces[0].mana_cost) || "",
      v: card.cmc || 0,
      t: tl,
      ci: ciString(card),
      r: roles,
      pr: refined.pr,
      m: mechanics(card),
      s: subtypes(tl),
      k: card.edhrec_rank || 0,
      gc: ourGc ? 1 : 0,
      o: card.oracle_id,
      p: card.prices && card.prices.usd ? Number(card.prices.usd) : null,
    };
    if (scryGc !== ourGc) row.x = 1;
    if (/Legendary/.test(tl)) row.ot = text;
    cards.push(row);
  }
  console.log(`oracle cards read ${seen}, kept ${cards.length}`);
  return cards;
}

async function main() {
  mkdirSync(CACHE, { recursive: true });
  mkdirSync(DATA, { recursive: true });
  await ensure(ORACLE_URL, join(CACHE, "oracle-cards.jsonl.gz"));
  await ensure(TAGS_URL, join(CACHE, "oracle-tags.jsonl.gz"));
  await ensure(SPELL_URL, join(CACHE, "variants.json.gz"));
  if (!existsSync(join(CACHE, "combos_slim.json"))) {
    const py = spawnSync("python3", [
      join(ROOT, "scripts/extract_combos.py"),
      join(CACHE, "variants.json.gz"),
      join(CACHE, "combos_slim.json"),
    ], { stdio: "inherit" });
    if (py.status !== 0) process.exit(py.status || 1);
  }
  console.log("loading tags…");
  const tagMap = await loadTags(join(CACHE, "oracle-tags.jsonl.gz"));
  console.log(`tags for ${tagMap.size} oracle ids`);
  const cards = await buildCards(tagMap);
  const rawCards = Buffer.from(JSON.stringify(cards));
  writeFileSync(join(DATA, "cards_slim.json.gz"), gzipSync(rawCards, { level: 9 }));
  const combos = JSON.parse(readFileSync(join(CACHE, "combos_slim.json"), "utf8"));
  const rawCombos = Buffer.from(JSON.stringify(combos));
  writeFileSync(join(DATA, "combos_slim.json.gz"), gzipSync(rawCombos, { level: 9 }));
  await fetchEdhrec();
  const meta = {
    built: new Date().toISOString(),
    oracle_cards: ORACLE_URL,
    oracle_tags: TAGS_URL,
    spellbook: SPELL_URL,
    cards: cards.length,
    cards_bytes: rawCards.length,
    combos: combos.length,
    combos_bytes: rawCombos.length,
    note: "Precomputed for the static page. The browser does not call Scryfall, EDHREC, or Commander Spellbook for a normal recommendation.",
  };
  writeFileSync(join(DATA, "recs-meta.json"), JSON.stringify(meta, null, 1));
  console.log(JSON.stringify(meta, null, 1));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
