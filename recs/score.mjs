/**
 * Client-side port of the deck recommender scorer.
 * Card roles and mechanics are already on the slim index. This file only scores.
 *
 * schema_version 1. Scores are judgment, not test-proven.
 */
import { detectThemes, matchesFiredTheme } from "./themes.mjs";
import { evaluateTraps, prepareTraps } from "./traps.mjs";
export const WEIGHTS = { edhrec: 0.40, role_fit: 0.22, theme: 0.16, combo: 0.08, popularity: 0.09, curve: 0.05 };
const EDHREC_UNKNOWN = 0.30;
export const ROLE_TARGETS = {
  ramp: 10, draw: 10, removal: 8, wipe: 2, tutor: 2, protection: 3,
  recursion: 2, counterspell: 2, wincon: 2,
};
const ROLE_IMPORTANCE = {
  ramp: 1, draw: 1, removal: 1, wipe: 0.6, tutor: 0.5, protection: 0.8,
  recursion: 0.6, counterspell: 0.5, wincon: 0.35, land: 1, copy: 0.7,
};
const ROLE_LABEL = {
  ramp: "ramp", draw: "card draw", removal: "removal", wipe: "board wipes", tutor: "tutors",
  protection: "protection", recursion: "recursion", counterspell: "counterspells",
  wincon: "win conditions", copy: "spell copy", land: "lands", fixing: "mana fixing",
  utility_land: "utility lands", token_maker: "token makers", payoff: "payoffs",
  voltron_wincon: "equipment and auras", storm: "storm", blink: "blink",
};
const THEME_LABEL = {
  spell_copy: "spell copying", spell_cast_trigger: "cast triggers", cost_reduction: "spell cost reduction",
  impulse: "impulse draw", untap: "untap effects", extra_turn: "extra turns", etb: "enter-the-battlefield",
  blink: "flicker", sacrifice: "sacrifice", counters: "+1/+1 counters", tokens: "tokens",
  graveyard: "graveyard", landfall: "landfall", death_trigger: "sacrifice", auras: "auras", equipment: "equipment", artifact_matters: "artifacts",
  enchantment_matters: "enchantments", lifegain: "lifegain", burn_drain: "burn",
  discard_loot: "looting", mana_double: "mana doubling", flash: "flash",
  counterspell_m: "counterspells", haste_attack: "attacking", mill_self: "library manipulation",
  big_creatures: "big creatures", gives_vigilance: "vigilance", tap_creature: "tap outlets",
  mld: "mass land denial",
  is_instant: "instants", is_sorcery: "sorceries", is_artifact: "artifacts",
  is_enchantment: "enchantments", is_creature: "creatures", is_planeswalker: "planeswalkers",
};
const TYPE_WORD = {
  is_instant: "instant", is_sorcery: "sorcery", is_artifact: "artifact",
  is_enchantment: "enchantment", is_creature: "creature", is_planeswalker: "planeswalker",
};
const LAND_TARGET = 36;
const BASIC = /^(snow-covered )?(plains|island|swamp|mountain|forest|wastes)$/i;
const GENERIC_STAPLES = new Set([
  "sol ring", "arcane signet", "command tower", "fellwar stone", "mind stone",
  "thought vessel", "commander's sphere", "exotic orchard", "path of ancestry",
  "arcane sanctum", "opulent palace", "jungle shrine", "crimson mire", "seaside citadel",
].map((name) => name));
function genericStapleName(name) {
  const key = norm(name);
  if (GENERIC_STAPLES.has(key)) return true;
  return /^talisman of /.test(key);
}

const KALAMAX_KEEPERS = [
  "Test of Priorities", "Signal the Clans", "The Reaver Cleaver",
  "Oko, Thief of Crowns", "Sol Ring",
];
const KALAMAX_NEVER = [
  "Nexus of Fate", "Sage of Hours", "Gift of the Viper", "Seedborn Muse", "Seasons Past",
  "Force of Will", "Fierce Guardianship", "Mystical Tutor", "Mana Drain",
  "Narset's Reversal", "Reverberate", "Twincast", "Increasing Vengeance",
  "Fork", "Wild Ricochet", "Dramatic Reversal", "Return the Favor", "Prophet of Kruphix",
];

/** copy and storm are both role ids and theme ids. Keep the namespaces apart. */
export function roleId(id) {
  return id === "copy" || id === "storm" ? "role:" + id : id;
}
export function themeId(id) {
  return id === "copy" || id === "storm" ? "theme:" + id : id;
}
export function bareId(id) {
  return String(id || "").replace(/^(?:role|theme):/, "");
}

export function norm(s) {
  return String(s || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\u2019/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}
export function front(s) {
  return String(s || "").split(" // ")[0].trim();
}
export function clamp(x, lo = 0, hi = 1) {
  return Math.max(lo, Math.min(hi, x));
}
function popPrior(rank) {
  if (!rank) return 0;
  return clamp(1 - Math.log10(Math.max(rank, 1)) / 4.4);
}
function edhrecComponent(e) {
  if (!e) return null;
  return 0.65 * clamp(e.inclusion / 0.60) + 0.35 * clamp((e.synergy || 0) / 0.50);
}
function strongText(produces) {
  const blob = (produces || []).join(" | ").toLowerCase();
  return blob.includes("infinite") || blob.includes("win the game") || blob.includes("lose the game");
}

function sectionOf(hdr) {
  const h = String(hdr || "").trim().toLowerCase().replace(/:$/, "");
  if (h.startsWith("commander")) return "commander";
  if (h === "sideboard" || h === "sb") return "side";
  if (h === "maybeboard" || h === "maybe") return "maybe";
  return "main";
}

function categoryTag(name) {
  const m = String(name).match(/(?:\[|\(|\{|\*)\s*(sideboard|maybeboard|maybe)\s*(?:\]|\)|\}|\*)\s*$/i);
  if (!m) return null;
  const word = m[1].toLowerCase();
  return { bucket: word === "sideboard" ? "side" : "maybe", name: name.slice(0, m.index).trim() };
}

export function parseDeckText(text) {
  const commanders = [];
  const cards = [];
  const maybeboard = [];
  const sideboard = [];
  let section = "main";
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line0 = raw.trim();
    if (!line0) continue;
    if (/^(sideboard|maybeboard|maybe)\s*:?$/i.test(line0)) {
      section = sectionOf(line0);
      continue;
    }
    const head = line0.match(/^(?:\/\/|#)\s*(.+)$/);
    if (head || line0.startsWith("[")) {
      section = sectionOf(head ? head[1] : line0.replace(/^\[|\]$/g, ""));
      continue;
    }
    if (section === "side") {
      /* collected below once the name is parsed */
    }
    let line = line0;
    let isCmdr = section === "commander" || /\*CMDR\*/i.test(line);
    line = line.replace(/\*CMDR\*/ig, " ").trim();
    const mm = line.match(/^(\d+)\s*x?\s+(.+)$/i);
    let qty = 1;
    let name = line;
    if (mm) {
      qty = Number(mm[1]);
      name = mm[2];
    }
    // Archidekt's own export: "1x Sol Ring (c21) 263 *F* [Ramp,Maybeboard{noDeck}{noPrice}]".
    // The first category decides where the card sits; "{top}" or "Commander" marks the commander.
    let archBucket = "";
    const brk = name.match(/\s*\[([^\]]*)\]\s*$/);
    if (brk) {
      const first = brk[1].split(",")[0] || "";
      const primary = first.replace(/\{[^}]*\}/g, "").trim().toLowerCase();
      if (primary === "sideboard") archBucket = "side";
      else if (primary === "maybeboard" || primary === "maybe") archBucket = "maybe";
      else if (primary === "commander" || /\{top\}/i.test(first)) isCmdr = true;
      name = name.slice(0, brk.index).trim();
    }
    name = name.replace(/\s+\*[FE]\*\s*$/i, "").trim();
    const tagged = categoryTag(name);
    let bucketName = archBucket || section;
    if (tagged) {
      name = tagged.name;
      bucketName = tagged.bucket;
    }
    name = name.replace(/\s*\([A-Za-z0-9]{2,8}\)(?:\s+\d+)?(?:\s*[\w*-]+)?\s*$/i, "").split("|")[0].trim();
    if (!name || /^[-=]{3,}$/.test(name)) continue;
    const entry = { name, qty: qty > 0 ? qty : 1 };
    if (isCmdr && bucketName !== "side" && bucketName !== "maybe") commanders.push(entry);
    else if (bucketName === "maybe") maybeboard.push(entry);
    else if (bucketName === "side") sideboard.push(entry);
    else cards.push(entry);
  }
  return { commanders, cards, maybeboard, sideboard };
}

function syntheticBasic(name) {
  const clean = name.replace(/^snow-covered\s+/i, "");
  const ci = { plains: "W", island: "U", swamp: "B", mountain: "R", forest: "G", wastes: "" }[clean.toLowerCase()] || "";
  return {
    n: name, c: "", v: 0, t: `Basic Land — ${clean}`, ci, r: ["land"], pr: "land",
    m: [], s: [clean], k: 0, gc: 0, o: "", p: null, basic: true,
  };
}

function addCombo(map, combo) {
  for (const name of combo.names) {
    const key = norm(name);
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(combo);
    const face = norm(front(name));
    if (face !== key) {
      let other = map.get(face);
      if (!other) {
        other = [];
        map.set(face, other);
      }
      other.push(combo);
    }
  }
}

function indexPairs(pairs) {
  const map = new Map();
  if (!pairs || !Array.isArray(pairs.combos) || !Array.isArray(pairs.cards)) return map;
  const names = pairs.cards.map((row) => row[0]);
  for (const row of pairs.combos) {
    const idxs = row[1] || [];
    const comboNames = idxs.map((index) => names[index]).filter(Boolean);
    if (comboNames.length < 2) continue;
    addCombo(map, {
      names: comboNames,
      produces: String(row[2] || "").split("; ").filter(Boolean),
      pop: row[3] || 0,
      id: row[0],
      n: comboNames.length,
      must: (row[7] || []).map((index) => names[index]).filter(Boolean),
    });
  }
  return map;
}

export function indexData({ cards, combos, pairs, block2, edhrec, staples, gameChangers, fastMana, banned, meta, themes, creatureTypes, traps }) {
  const byName = new Map();
  for (const card of cards) {
    byName.set(norm(card.n), card);
    const f = norm(front(card.n));
    if (!byName.has(f)) byName.set(f, card);
  }
  const combosByName = new Map();
  for (const row of combos || []) {
    const [names, produces, pop, id] = row;
    addCombo(combosByName, { names, produces: produces || [], pop: pop || 0, id, n: names.length });
  }
  const pairsByName = indexPairs(pairs);
  const block = indexBlock2(block2);
  const edhBy = new Map();
  if (edhrec && edhrec.cards) {
    for (const row of edhrec.cards) {
      edhBy.set(norm(row.card), row);
      edhBy.set(norm(front(row.card)), row);
    }
  }
  const gc = new Map();
  for (const card of (gameChangers && gameChangers.cards) || []) gc.set(norm(card.name), card.category);
  for (const [alias, canonical] of Object.entries((gameChangers && gameChangers.aliases) || {})) {
    const cat = gc.get(norm(canonical)) || gc.get(norm(front(canonical)));
    if (cat) gc.set(norm(alias), cat);
  }
  const fast = new Set();
  for (const name of (fastMana && fastMana.cards) || []) {
    if (norm(name) === "sol ring") continue;
    fast.add(norm(name));
    fast.add(norm(front(name)));
  }
  const ban = new Set();
  for (const name of (banned && banned.cards) || []) {
    ban.add(norm(name));
    ban.add(norm(front(name)));
  }
  return {
    cards, byName, combosByName, pairsByName, blockByName: block.byName, blockRows: block.rows, edhrec: edhrec || null, edhBy, staples: staples || { cards: {} }, gc, fast, ban, meta: meta || {},
    themes: themes || [], creatureTypes: creatureTypes || [], traps: prepareTraps(traps),
  };
}

function lookup(db, name) {
  return db.byName.get(norm(name)) || db.byName.get(norm(front(name))) || (BASIC.test(name) ? syntheticBasic(name) : null);
}
function deckHas(names, name) {
  return names.has(norm(name)) || names.has(norm(front(name)));
}
const BLOCK_HARD = 1 | 4 | 8 | 32;
const BLOCK_TEMPLATE = 16;

function cardBlob(card) {
  return norm([card.n, card.t, card.ot, ...(card.kw || []), ...(card.m || [])].filter(Boolean).join(" "));
}

function meetsReqPart(card, part) {
  const blob = cardBlob(card);
  const phrase = norm(part);
  if (!phrase) return false;
  if (/persist|undying/.test(phrase)) {
    if (/creature/.test(phrase) && !/\bcreature\b/.test(blob)) return false;
    if (/green/.test(phrase) && !(card.ci || "").includes("G")) return false;
    const persist = /\bpersist\b/.test(blob);
    const undying = /\bundying\b/.test(blob);
    if (/persist or undying|undying or persist/.test(phrase)) return persist || undying;
    if (/persist/.test(phrase) && /undying/.test(phrase)) return persist && undying;
    if (/persist/.test(phrase)) return persist;
    return undying;
  }
  if (/extra turn/.test(phrase)) return (card.m || []).includes("extra_turn");
  return false;
}

function deckMeetsReq(req, rows) {
  if (!req) return true;
  return req.split(/\s+\+\s+/).every((part) => rows.some((card) => meetsReqPart(card, part)));
}

function indexBlock2(block2) {
  const byName = new Map();
  const rows = [];
  if (!block2 || !Array.isArray(block2.rows) || !Array.isArray(block2.cards)) return { byName, rows };
  const names = block2.cards.map((card) => card[0]);
  const push = (name, entry) => {
    for (const key of [norm(name), norm(front(name))]) {
      if (!key) continue;
      let list = byName.get(key);
      if (!list) {
        list = [];
        byName.set(key, list);
      }
      list.push(entry);
    }
  };
  for (const row of block2.rows) {
    const a = names[row[0]];
    const b = names[row[1]];
    if (!a || !b) continue;
    const item = { a, b, result: row[2] || "", flags: row[3] || 0, id: row[4], req: row[5] || "" };
    rows.push(item);
    push(a, { other: b, result: item.result, flags: item.flags, id: item.id, req: item.req });
    push(b, { other: a, result: item.result, flags: item.flags, id: item.id, req: item.req });
  }
  return { byName, rows };
}
function isGc(db, card) {
  return !!(card && (card.gc || db.gc.has(norm(card.n)) || db.gc.has(norm(front(card.n)))));
}
function gcCategory(db, card) {
  return db.gc.get(norm(card.n)) || db.gc.get(norm(front(card.n))) || (card.gc ? "Game Changer" : "");
}
function isFast(db, card) {
  return db.fast.has(norm(card.n)) || db.fast.has(norm(front(card.n)));
}
function isBanned(db, card) {
  return db.ban.has(norm(card.n)) || db.ban.has(norm(front(card.n)));
}

function commanderConstraints(oracle) {
  const text = oracle || "";
  return {
    wantsTapped: /if [^.\n]{0,60} is tapped/i.test(text),
    instantOnly: /first instant spell/i.test(text) && !/instant or sorcery/i.test(text),
    copiesInstant: /copy that spell/i.test(text) && /instant/i.test(text),
  };
}

function bracketCaps(bracket) {
  if (bracket >= 5) return { gc: Infinity, fm: Infinity, noTwoCard: false, oneExtra: false, noMld: false };
  const gc = { 1: 0, 2: 0, 3: 3, 4: 6 }[bracket];
  const fm = { 1: 0, 2: 0, 3: 0, 4: 3 }[bracket];
  return {
    gc: gc == null ? Infinity : gc,
    fm: fm == null ? Infinity : fm,
    noTwoCard: bracket <= 3,
    oneExtra: bracket <= 3,
    noMld: bracket <= 4,
  };
}

export function detectBracket(summary) {
  if (!summary) return 3;
  // Over the Bracket 4 caps is Bracket 5. Mass land denial is outside Bracket 4.
  if ((summary.game_changers || 0) > 6 || (summary.fast_mana || 0) > 3 || (summary.mass_land_denial || 0) > 0) return 5;
  if (summary.fast_mana > 0 || summary.two_card_combos > 0 || summary.game_changers > 3 || summary.extra_turns > 1) return 4;
  if ((summary.game_changers || 0) > 0) return 3;
  // No Game Changers is not bumped up to 3. Tutors or an extra turn stay at 2.
  // None of those is Bracket 1. The selector can still override.
  if ((summary.tutors || 0) > 0 || (summary.extra_turns || 0) > 0) return 2;
  return 1;
}

export function tierForRank(rank) {
  if (rank <= 15) return "top";
  if (rank <= 40) return "strong";
  return "look";
}

const CUT_PROTECT = new Set([
  "venser, shaper savant", "restoration angel", "ghostly flicker", "eerie interlude",
  "felidar guardian", "panharmonicon", "conjurer's closet", "bloom tender", "relic of legends",
]);

export function presentationRole(row) {
  if (!row) return "other";
  const themes = row.th || [];
  const roles = row.r || [];
  if (themes.includes("blink") && (row.pr === "protection" || row.pr === "other") && roles.every((role) => role === "protection" || role === "other")) {
    return "blink";
  }
  return row.pr || "other";
}

function themeLabel(id) {
  return THEME_LABEL[id] || id;
}

function leadThemes(text) {
  const tests = [
    ["death_trigger", "sacrifice", /creature dying|whenever (?:a|another|one or more) creatures?(?: you control)? dies/i],
    ["landfall", "landfall", /landfall|additional land|whenever a land/i],
    ["auras", "auras", /\bauras?\b|enchanted creature/i],
    ["equipment", "equipment", /\bequipment\b|equipped creature/i],
    ["tokens", "tokens", /creature tokens you control|create[s]? [^.]{0,40}token/i],
    ["spell_copy", "spell copying", /copy that spell|whenever you copy|copy an instant/i],
  ];
  const out = [];
  for (const [id, label, rx] of tests) if (rx.test(text || "")) out.push({ id, label });
  return out;
}

function buildReason(card, scored, ctx) {
  const parts = [];
  const e = scored.e;
  if (e) {
    const pct = Math.round(e.inclusion * 100);
    const syn = Math.abs(e.synergy || 0) >= 0.05
      ? ` (${e.synergy >= 0 ? "+" : ""}${Math.round(e.synergy * 100)}% synergy)`
      : "";
    parts.push(`In ${pct}% of ${ctx.short} decks on EDHREC${syn}`);
  }
  const fill = (scored.fills || []).find((row) => row.gap > 0);
  if (fill && ctx.gaps[fill.role]) {
    const g = ctx.gaps[fill.role];
    parts.push(`fills the ${ROLE_LABEL[fill.role] || fill.role} gap (${g.have} in the deck, a typical list has about ${g.target})`);
  }
  const typeFront = String(card.t || "").split(" — ")[0];
  if (ctx.constraints.instantOnly && /\bInstant\b/.test(typeFront)) {
    parts.push(`${ctx.short} copies the first instant each turn while tapped, and this is an instant`);
  } else if (ctx.constraints.instantOnly && /\bSorcery\b/.test(typeFront) && !/\bInstant\b/.test(typeFront)) {
    parts.push(`sorcery, so ${ctx.short} does not copy it`);
  }
  if (ctx.constraints.wantsTapped && (card.m || []).includes("tap_creature")) {
    parts.push(`taps a creature you control, which is how ${ctx.short} gets to copy a spell`);
  }
  const mech = (scored.mechanicThemes || []).find((id) => !id.startsWith("is_"));
  if (mech) parts.push(`fits the deck's ${themeLabel(mech)}`);
  if (scored.combo && scored.combo.n_cards > 2) {
    parts.push(`one card away from a combo with ${scored.combo.with.join(" + ")}`);
  }
  if (scored.themeHit) parts.push(`fits this deck's ${scored.themeHit.name} plan`);
  if (!parts.length) return "";
  const specific = parts.some((part) => !part.startsWith("In "));
  if (!specific) return "";
  let text = parts.slice(0, 3).join("; ");
  return text.charAt(0).toUpperCase() + text.slice(1) + ".";
}

function blockHits(db, card, partners, deckRows) {
  const list = (db.blockByName && (db.blockByName.get(norm(card.n)) || db.blockByName.get(norm(front(card.n))))) || [];
  const reasons = [];
  const seen = new Set();
  for (const row of list) {
    if ((row.flags & BLOCK_HARD) === 0) continue;
    if (!deckHas(partners, row.other)) continue;
    const key = String(row.id) + "|" + norm(row.other);
    if (seen.has(key)) continue;
    seen.add(key);
    reasons.push(`Two-card combo (bracket 3 bans) with ${row.other}.`);
  }
  return { reasons: [...new Set(reasons)], warnings: [] };
}

function combosFor(db, card, inDeck, byName, commanders) {
  const self = new Set([norm(card.n), norm(front(card.n))]);
  const table = byName || db.combosByName;
  const list = table.get(norm(card.n)) || table.get(norm(front(card.n))) || [];
  const two = [];
  const loops = [];
  const near = [];
  const seen = new Set();
  let threat = null;
  const cmd = commanders || null;
  for (const combo of list) {
    const seenId = combo.id || combo.names.join("|");
    if (seen.has(seenId)) continue;
    seen.add(seenId);
    const others = combo.names.filter((name) => !self.has(norm(name)) && !self.has(norm(front(name))));
    if (others.length !== combo.n - 1) continue;
    const present = others.filter((name) => deckHas(inDeck, name));
    if (present.length === others.length) {
      if (combo.n === 2) two.push({ combo, present });
      else near.push({ combo, present });
      if (combo.n >= 3 && strongText(combo.produces)) {
        const tutorInDeck = present.some((name) => {
          const row = lookup(db, name);
          return row && (row.r || []).includes("tutor");
        });
        if (tutorInDeck || (card.r || []).includes("tutor")) loops.push({ combo, present });
      }
    }
    if (cmd && combo.n === 3 && /infinite/.test((combo.produces || []).join(" ").toLowerCase())) {
      const involvesCommander = combo.names.some((name) => cmd.has(norm(name)) || cmd.has(norm(front(name))));
      const missing = others.filter((name) => !deckHas(inDeck, name));
      if (involvesCommander && missing.length === 1 && present.length >= 1) {
        const missingRow = lookup(db, missing[0]);
        const popular = (combo.pop || 0) >= 40 || (missingRow && missingRow.k && missingRow.k <= 2500);
        if (popular && (!threat || (combo.pop || 0) > threat.pop)) threat = { missing: missing[0], pop: combo.pop || 0 };
      }
    }
  }
  return { two, loops, near, threat };
}

export function recommend(deck, db, options = {}) {
  const top = options.top || 120;
  const cutN = Math.min(options.cuts == null ? 5 : options.cuts, 5);
  const commanders = (deck.commanders || []).map((name) => lookup(db, name)).filter(Boolean);
  if (!commanders.length) {
    return { error: "No commander in that list. Put the commander under a Commander heading, or add *CMDR* after the name." };
  }
  const missingCmd = (deck.commanders || []).filter((name) => !lookup(db, name));
  const mainRows = [];
  const unmatched = missingCmd.slice();
  const commanderKeys = new Set((deck.commanders || []).flatMap((name) => [norm(name), norm(front(name))]));
  const maybeNames = (deck.maybeboard || []).map((entry) => (typeof entry === "string" ? entry : entry.name)).filter(Boolean);
  const sideNames = (deck.sideboard || []).map((entry) => (typeof entry === "string" ? entry : entry.name)).filter(Boolean);
  const maybeKeys = new Set(maybeNames.flatMap((name) => [norm(name), norm(front(name))]));
  const sideKeys = new Set(sideNames.flatMap((name) => [norm(name), norm(front(name))]));
  const parked = (entry) => {
    const cats = (entry.categories || []).join(" ").toLowerCase();
    if (/\bsideboard\b/.test(cats)) return "side";
    if (/\bmaybeboard\b|\bmaybe\b/.test(cats)) return "maybe";
    return "";
  };
  for (const entry of deck.cards || []) {
    const where = parked(entry);
    if (where === "side") {
      sideKeys.add(norm(entry.name));
      sideKeys.add(norm(front(entry.name)));
      if (!sideNames.includes(entry.name)) sideNames.push(entry.name);
      continue;
    }
    if (where === "maybe") {
      maybeKeys.add(norm(entry.name));
      maybeKeys.add(norm(front(entry.name)));
      if (!maybeNames.includes(entry.name)) maybeNames.push(entry.name);
      continue;
    }
    if (commanderKeys.has(norm(entry.name)) || commanderKeys.has(norm(front(entry.name)))) continue;
    const row = lookup(db, entry.name);
    if (!row) {
      unmatched.push(entry.name);
      continue;
    }
    mainRows.push({ row, qty: entry.qty || 1, categories: entry.categories || [] });
  }
  const inDeck = new Set();
  for (const row of commanders) {
    inDeck.add(norm(row.n));
    inDeck.add(norm(front(row.n)));
  }
  for (const entry of mainRows) {
    inDeck.add(norm(entry.row.n));
    inDeck.add(norm(front(entry.row.n)));
  }
  const deckIdentity = new Set();
  for (const row of commanders) for (const ch of row.ci || "") deckIdentity.add(ch);
  const oracle = commanders.map((row) => row.ot || "").join("\n");
  const constraints = commanderConstraints(oracle);
  const kalamax = commanders.some((row) => row.n === "Kalamax, the Stormsire");
  const keepers = new Set((options.keepers || []).map(norm).filter(Boolean));
  if (kalamax) for (const name of KALAMAX_KEEPERS) keepers.add(norm(name));

  const primary = {};
  const multi = {};
  let nonlandCmc = 0;
  let nonlandN = 0;
  let mainQty = 0;
  const gcNames = [];
  const fastNames = [];
  const extraNames = [];
  const mldNames = [];
  const disagree = [];
  function note(row, qty) {
    primary[row.pr || "other"] = (primary[row.pr || "other"] || 0) + qty;
    for (const role of row.r || []) multi[role] = (multi[role] || 0) + qty;
    if (!/Basic/.test(row.t || "") && "Land" !== String(row.t).split(" — ")[0] && !String(row.t).includes("Land")) {
      /* nonlands counted below */
    }
  }
  for (const row of commanders) note(row, 1);
  for (const entry of mainRows) {
    note(entry.row, entry.qty);
    mainQty += entry.qty;
    if (!String(entry.row.t).includes("Land")) {
      nonlandCmc += (entry.row.v || 0) * entry.qty;
      nonlandN += entry.qty;
    }
  }
  const allRows = commanders.concat(mainRows.map((entry) => entry.row));
  const seenGc = new Set();
  for (const row of allRows) {
    if (isGc(db, row) && !seenGc.has(norm(row.n))) {
      seenGc.add(norm(row.n));
      gcNames.push(row.n);
    }
    if (isFast(db, row)) fastNames.push(row.n);
    if ((row.m || []).includes("extra_turn")) extraNames.push(row.n);
    if ((row.m || []).includes("mld")) mldNames.push(row.n);
    if (row.x) disagree.push(row.n);
  }

  const deckRows = allRows;
  let twoInDeck = 0;
  const comboPairs = [];
  const comboCardKeys = new Set();
  for (const row of db.blockRows || []) {
    if ((row.flags & BLOCK_HARD) === 0) continue;
    if (!deckHas(inDeck, row.a) || !deckHas(inDeck, row.b)) continue;
    if ((row.flags & BLOCK_TEMPLATE) && !deckMeetsReq(row.req, deckRows)) continue;
    twoInDeck += 1;
    comboPairs.push(`${row.a} + ${row.b}`);
    comboCardKeys.add(norm(row.a));
    comboCardKeys.add(norm(row.b));
  }

  const summaryBits = {
    game_changers: gcNames.length,
    fast_mana: new Set(fastNames.map(norm)).size,
    two_card_combos: twoInDeck,
    extra_turns: new Set(extraNames.map(norm)).size,
    mass_land_denial: new Set(mldNames.map(norm)).size,
    tutors: primary.tutor || 0,
  };
  const detected = detectBracket(summaryBits);
  const bracket = options.bracket || detected;
  const caps = bracketCaps(bracket);

  const jeff = detectThemes(commanders[0], mainRows.map((entry) => entry.row), db.themes || [], db.creatureTypes || []);
  const leads = leadThemes(oracle);
  const focusIds = new Set(leads.map((item) => themeId(item.id)));
  for (const theme of jeff.themes.slice(0, 2)) focusIds.add(themeId(theme.id));
  const leadIds = new Set([...focusIds, ...jeff.themes.map((theme) => themeId(theme.id))]);
  const targets = Object.assign({ token_maker: 6, payoff: 3, voltron_wincon: 3, copy: 4, storm: 1, wipe: 2, blink: 0 }, ROLE_TARGETS);
  let landTarget = LAND_TARGET;
  if (focusIds.has("landfall") || focusIds.has("lands_matter")) {
    landTarget = 40;
    targets.ramp = 12;
    targets.draw = 12;
    targets.removal = 8;
    targets.wipe = 2;
    targets.payoff = 4;
  }
  if (focusIds.has("tokens") || focusIds.has("aristocrats_sacrifice") || focusIds.has("death_trigger")) {
    targets.token_maker = 8;
    targets.wipe = 1;
    targets.payoff = 5;
  }
  if (focusIds.has("auras") || focusIds.has("equipment") || focusIds.has("voltron_equipment_auras")) {
    targets.voltron_wincon = 8;
    targets.protection = 2;
  }
  if (focusIds.has("graveyard_reanimator") || focusIds.has("self_mill")) {
    targets.recursion = Math.max(targets.recursion || 0, 8);
    targets.removal = Math.max(targets.removal || 0, 6);
    targets.draw = Math.max(targets.draw || 0, 8);
    targets.payoff = Math.max(targets.payoff || 0, 3);
  }
  if (focusIds.has("blink")) targets.blink = Math.max(targets.blink || 0, 6);
  const wantsCopy = constraints.copiesInstant || constraints.instantOnly || /copy (that|the|an|target) spell|whenever you copy|magecraft|instant or sorcery spell/i.test(oracle);
  if (wantsCopy) {
    targets.copy = 6;
    targets.counterspell = 3;
  } else {
    targets.copy = 0;
  }
  if (!(focusIds.has("tokens") || focusIds.has("aristocrats_sacrifice") || focusIds.has("death_trigger"))) {
    targets.token_maker = 0;
  }
  if (!(focusIds.has("auras") || focusIds.has("equipment") || focusIds.has("voltron_equipment_auras"))) {
    targets.voltron_wincon = 0;
  }
  if (!focusIds.has("blink")) targets.blink = 0;
  const haveEdh = !!(db.edhrec && db.edhrec.cards && db.edhrec.cards.length);
  if (!haveEdh) {
    const keep = new Set(["land", "ramp", "draw", "removal", "recursion", "protection"]);
    if (focusIds.has("auras") || focusIds.has("equipment") || focusIds.has("voltron_equipment_auras")) {
      keep.add("voltron_wincon");
      keep.add("protection");
    }
    if (focusIds.has("tokens") || focusIds.has("aristocrats_sacrifice") || focusIds.has("death_trigger")) {
      keep.add("token_maker");
      keep.add("payoff");
    }
    if (focusIds.has("landfall") || focusIds.has("lands_matter")) {
      keep.add("ramp");
      keep.add("draw");
    }
    if (focusIds.has("graveyard_reanimator") || focusIds.has("self_mill")) {
      keep.add("recursion");
      keep.add("removal");
      keep.add("draw");
      keep.add("payoff");
    }
    if (focusIds.has("blink")) keep.add("blink");
    if (wantsCopy) {
      keep.add("copy"); // sealed to role:copy after the keep pass
      keep.add("counterspell");
      keep.add("draw");
      keep.add("ramp");
    }
    for (const role of Object.keys(targets)) {
      if (!keep.has(role)) targets[role] = 0;
    }
  }
  for (const id of ["copy", "storm"]) {
    if (Object.prototype.hasOwnProperty.call(targets, id)) {
      targets[roleId(id)] = targets[id];
      delete targets[id];
    }
  }
  const gaps = {};
  for (const [role, target] of Object.entries(targets)) {
    if (bareId(role) === "counterspell" && !deckIdentity.has("U")) continue;
    const have = primary[bareId(role)] || 0;
    if (!target) {
      gaps[role] = { have, target: 0, gap: 0 };
      continue;
    }
    gaps[role] = { have, target, gap: Math.round(clamp((target - have) / target, -1, 1) * 1000) / 1000 };
  }
  const lands = primary.land || 0;
  gaps.land = { have: lands, target: landTarget, gap: Math.round(clamp((landTarget - lands) / landTarget, -1, 1) * 1000) / 1000 };

  const mechShare = {};
  for (const entry of mainRows) {
    for (const mech of entry.row.m || []) mechShare[mech] = (mechShare[mech] || 0) + entry.qty;
  }
  const cmdMechs = new Set(commanders.flatMap((row) => row.m || []));
  const cmdText = norm(oracle);
  const themeW = {};
  const mechIds = new Set([...Object.keys(THEME_LABEL)]);
  for (const mech of mechIds) {
    const share = (mechShare[mech] || 0) / Math.max(1, mainQty);
    let w = 0;
    if (TYPE_WORD[mech]) {
      const word = TYPE_WORD[mech];
      if (new RegExp(`\\b${word}\\b`, "i").test(cmdText)) w = mech === "is_instant" && constraints.instantOnly ? 0.35 : 0.45;
      else if (share >= 0.30 && mech !== "is_creature") w = clamp(share);
      else if (mech === "is_creature" && share >= 0.45) w = 0.35;
    } else if (mech !== "mld" && mech !== "gives_vigilance") {
      if (cmdMechs.has(mech)) w = 0.55 + Math.min(0.3, share * 1.5);
      else if (share >= 0.10) w = Math.min(0.45, share * 1.6);
    }
    if (w >= 0.2) themeW[mech] = w;
  }
  leads.forEach((item, i) => {
    themeW[item.id] = Math.max(themeW[item.id] || 0, i === 0 ? 0.82 : 0.48);
  });
  if (leadIds.has("death_trigger")) delete themeW.lifegain;
  if (leadIds.has("landfall")) delete themeW.etb;
  const subCount = {};
  for (const entry of mainRows) {
    for (const sub of entry.row.s || []) subCount[sub] = (subCount[sub] || 0) + entry.qty;
  }
  const tribe = new Set();
  for (const row of commanders) {
    for (const sub of row.s || []) {
      if (sub === "Legendary") continue;
      if ((subCount[sub] || 0) >= 4 || new RegExp(`\\b${sub.toLowerCase()}s?\\b`, "i").test(cmdText)) tribe.add(sub);
    }
  }

  const avgCmc = nonlandN ? nonlandCmc / nonlandN : 0;
  let creatureQty = 0;
  for (const entry of mainRows) if (/\bCreature\b/.test(entry.row.t || "")) creatureQty += entry.qty;
  const creatureShare = creatureQty / Math.max(1, mainQty);
  const W = { ...WEIGHTS };
  if (!haveEdh) {
    const extra = W.edhrec;
    W.theme += extra * 0.70;
    W.role_fit += extra * 0.22;
    W.popularity += extra * 0.08;
    W.edhrec = 0;
  }
  const weightSum = Object.values(W).reduce((a, b) => a + b, 0);

  const short = front(commanders[0].n).split(",")[0];
  const ctx = { short, gaps, constraints, themeW };
  const trapIndex = db.traps;
  const deckSubtypes = new Map();
  const commanderSubtypes = new Map();
  const deckBag = { n: 0 };
  const cmdBag = { n: 0 };
  const noteSubs = (map, row, qty, bag) => {
    for (const sub of row.s || []) map.set(sub, (map.get(sub) || 0) + qty);
    if (trapIndex && (trapIndex.changelings.has(norm(row.n)) || trapIndex.changelings.has(norm(front(row.n))))) bag.n += qty;
  };
  for (const row of commanders) noteSubs(commanderSubtypes, row, 1, cmdBag);
  let landCount = 0;
  let nonbasicLands = 0;
  let creatureCount = 0;
  let spellCount = 0;
  let artifactCount = 0;
  let enchantmentCount = 0;
  for (const entry of mainRows) {
    noteSubs(deckSubtypes, entry.row, entry.qty, deckBag);
    const tl = String(entry.row.t || "").split(" // ")[0];
    if (/\bLand\b/.test(tl)) {
      landCount += entry.qty;
      if (!/\bBasic\b/.test(tl)) nonbasicLands += entry.qty;
    } else {
      if (/\bCreature\b/.test(tl)) creatureCount += entry.qty;
      if (/\bInstant\b|\bSorcery\b/.test(tl)) spellCount += entry.qty;
      if (/\bArtifact\b/.test(tl)) artifactCount += entry.qty;
      if (/\bEnchantment\b/.test(tl)) enchantmentCount += entry.qty;
    }
  }
  const trapCtx = {
    norm, front, keepers,
    metrics: {
      color_count: deckIdentity.size,
      land_count: landCount,
      nonbasic_land_count: nonbasicLands,
      creature_count: creatureCount,
      instant_sorcery_count: spellCount,
      artifact_count: artifactCount,
      enchantment_count: enchantmentCount,
      avg_cmc_nonland: avgCmc,
    },
    deckNames: inDeck,
    commanderNames: commanderKeys,
    deckSubtypes,
    commanderSubtypes,
    changelingCount: { deck: deckBag.n, commander: cmdBag.n },
    blinkOrTokens: focusIds.has("blink") || leadIds.has("etb") || leadIds.has("tokens") || leadIds.has("aristocrats_sacrifice") || leadIds.has("death_trigger") || leadIds.has("trigger_doubler"),
    tribal: (jeff && jeff.tribalType) || "",
    creatureHeavy: creatureCount >= 18,
  };

  function scoreCard(row, forCut) {
    const e = haveEdh ? (db.edhBy.get(norm(row.n)) || db.edhBy.get(norm(front(row.n))) || null) : null;
    let pp = popPrior(row.k);
    const ec = edhrecComponent(e);
    let edhVal = ec == null ? EDHREC_UNKNOWN * pp : ec;
    const staple = genericStapleName(row.n);
    if (haveEdh && staple && e) {
      const syn = clamp(Math.max(0, e.synergy || 0) / 0.50);
      const incl = clamp((e.inclusion || 0) / 0.60);
      edhVal = syn * 0.62 + incl * 0.42;
    }
    const fills = [];
    let primaryRole = presentationRole(row);
    const roleKey = roleId(primaryRole);
    if (gaps[roleKey] && gaps[roleKey].gap > 0) {
      const g = gaps[roleKey];
      fills.push({ gap: g.gap * (ROLE_IMPORTANCE[primaryRole] || 0.7), role: primaryRole, raw: g.gap });
    }
    if (String(row.t).includes("Land")) {
      const kept = fills.filter((fill) => fill.role !== "land");
      fills.length = 0;
      kept.forEach((fill) => fills.push(fill));
      if (gaps.land.gap > 0) fills.push({ gap: gaps.land.gap, role: "land", raw: gaps.land.gap });
    }
    fills.sort((a, b) => b.gap - a.gap);
    let rf = 0;
    if (fills.length) rf = fills[0].gap + 0.3 * fills.slice(1, 3).reduce((sum, fill) => sum + fill.gap, 0);
    if (haveEdh && staple && (primaryRole === "ramp" || primaryRole === "land")) rf *= 0.5;
    rf = clamp(rf) * (0.35 + 0.65 * Math.max(ec || 0, pp));
    const ms = (row.m || []).filter((mech) => themeW[mech]);
    const themeHit = matchesFiredTheme(row, jeff.themes, jeff.tribalType);
    let th = themeHit ? themeHit.weight : 0;
    const voltronLead = focusIds.has("voltron_equipment_auras") || focusIds.has("equipment") || focusIds.has("auras");
    if (voltronLead && /Equipment|\bAura\b/.test(row.t || "")) {
      th = Math.max(th, 1);
      if (!haveEdh && row.k && row.k <= 3500) pp = Math.max(pp, 0.62);
    }
    if (constraints.instantOnly && /\bSorcery\b/.test(String(row.t).split(" — ")[0]) && !/\bInstant\b/.test(String(row.t).split(" — ")[0])) {
      th *= 0.35;
    }
    const tribal = (String(row.t).includes("Creature") ? (row.s || []).filter((sub) => tribe.has(sub)) : []);
    if (tribal.length) th = 1 - (1 - th) * 0.5;
    const focusTheme = new Set(jeff.themes.slice(0, 2).map((theme) => themeId(theme.id)));
    if (haveEdh && themeHit && !focusTheme.has(themeId(themeHit.id)) && !leads.some((item) => themeId(item.id) === themeId(themeHit.id))) th *= 0.35;
    const found = combosFor(db, row, inDeck, null, commanderKeys);
    let cs = 0;
    let comboInfo = null;
    // pairs.json is the bonus list: popular combos that win the game.
    // The Bracket 3 block stays on the broader combos snapshot (found.two / found.loops).
    const bonus = combosFor(db, row, inDeck, db.pairsByName);
    const pool = [...bonus.near, ...bonus.two].filter((hit) => (hit.combo.must || []).every((name) => commanderKeys.has(norm(name)) || commanderKeys.has(norm(front(name)))));
    if (pool.length) {
      let best = null;
      for (const hit of pool) {
        const val = 0.15 + 0.1 * clamp(Math.log10(1 + (hit.combo.pop || 0)) / 5);
        if (!best || val > best[0]) best = [val, hit];
      }
      cs = Math.min(0.25, best[0]);
      const hit = best[1];
      comboInfo = {
        with: hit.present,
        produces: (hit.combo.produces || []).slice(0, 3),
        spellbook_id: hit.combo.id,
        n_cards: hit.combo.n,
        popularity: hit.combo.pop || 0,
        count: pool.length,
      };
    }
    let cv = 0;
    if (!String(row.t).includes("Land")) {
      cv = avgCmc > 2.6 ? clamp((avgCmc + 0.25 - (row.v || 0)) / 3) : clamp(0.5 - Math.abs((row.v || 0) - avgCmc) / 6);
    }
    if (!haveEdh && voltronLead && /Equipment|\bAura\b/.test(row.t || "") && row.k && row.k <= 3500) cv = Math.max(cv, 0.45);
    const comps = { edhrec: edhVal, role_fit: rf, theme: th, combo: cs, popularity: pp, curve: cv };
    const raw = Object.keys(W).reduce((sum, key) => sum + W[key] * comps[key], 0);
    let score = clamp(raw / (weightSum * 0.80)) * 100;
    if (!haveEdh && focusIds.has("voltron_equipment_auras") && /Equipment|\bAura\b/.test(row.t || "") && row.k && row.k <= 2500) {
      score = Math.max(score, 74);
    }
    if (!haveEdh && roleKey === roleId("recursion") && gaps[roleKey] && gaps[roleKey].gap > 0 && row.k && row.k <= 2000) {
      score = Math.max(score, 70);
    }
    if (haveEdh && e && !staple) {
      const incl = clamp((e.inclusion || 0) / 0.55);
      const syn = clamp(Math.max(0, e.synergy || 0) / 0.45);
      if (incl >= 0.3 || syn >= 0.22) score = Math.max(score, 34 + incl * 46 + syn * 18);
    }
    let trap = 1;
    const trapNotes = [];
    if (constraints.wantsTapped && ((row.m || []).includes("untap") || (row.m || []).includes("gives_vigilance"))) {
      trap = 0;
      trapNotes.push(`Untaps ${short} or gives vigilance, so the copy trigger stays off.`);
    }
    const supportShare = Math.max(...(row.m || []).filter((mech) => themeW[mech] && !mech.startsWith("is_")).map((mech) => (mechShare[mech] || 0) / Math.max(1, mainQty)), 0);
    if (!cmdMechs.has((row.m || []).find((mech) => themeW[mech] && !mech.startsWith("is_"))) && supportShare > 0 && supportShare < 0.08 && th > 0.2) {
      trap = Math.min(trap, 0.4);
      trapNotes.push("The deck has little that feeds this payoff.");
    }
    if ((row.v || 0) >= 6 && !(row.r || []).includes("wincon") && !(row.r || []).includes("wipe") && row.pr !== "voltron_wincon") {
      trap = Math.min(trap, 0.6);
    }
    if ((creatureShare >= 0.30 || leadIds.has("tokens")) && (row.m || []).includes("symmetric_wipe")) {
      trap = Math.min(trap, 0.45);
      trapNotes.push("This wipe hits your own creatures, and the deck goes wide.");
    }
    if ((row.m || []).includes("feeds_opponent")) {
      trap = Math.min(trap, 0.55);
      trapNotes.push("Gives an opponent a body or a card.");
    }
    if ((row.m || []).includes("lose_if_unpaid") && row.pr !== "wincon" && row.pr !== "voltron_wincon") {
      trap = Math.min(trap, 0.5);
      trapNotes.push("You lose the game if the extra cost is not paid.");
    }
    if (constraints.instantOnly && (row.m || []).includes("top_tutor")) {
      trap = Math.min(trap, 0.5);
      trapNotes.push("Copying a top-of-library tutor does not put a second card in hand.");
    }
    if (found.threat) {
      score *= 0.62;
      trapNotes.push(`Can go infinite with one more card (${found.threat.missing}).`);
    }
    if (!forCut && trapIndex) {
      const hit = evaluateTraps(trapIndex, row, trapCtx);
      if (hit.block.length) {
        trap = 0;
        trapNotes.push(...hit.block);
      } else {
        score *= hit.factor;
        trapNotes.push(...hit.warnings);
      }
    }
    score *= trap;
    const mechanicThemes = ms.slice().sort((a, b) => (themeW[b] || 0) - (themeW[a] || 0));
    const reason = buildReason(row, { e, fills, mechanicThemes, combo: comboInfo, themeHit }, ctx);
    return { score, comps, e, fills, mechanicThemes, tribal, combo: comboInfo, trap, trapNotes, reason, two: found.two, loops: found.loops, primaryRole, themeHit };
  }

  function gate(row, scored) {
    const reasons = [];
    const warnings = [];
    if (isBanned(db, row)) reasons.push("Banned in Commander.");
    const colors = [...(row.ci || "")];
    if (colors.some((ch) => !deckIdentity.has(ch))) reasons.push(`Outside ${[...deckIdentity].join("") || "colorless"} color identity.`);
    if (isGc(db, row) && !deckHas(inDeck, row.n)) {
      if (gcNames.length + 1 > caps.gc) reasons.push(`Game Changer (${gcCategory(db, row)}): the deck already has ${gcNames.length}, Bracket ${bracket} allows ${caps.gc}.`);
    }
    if (isFast(db, row) && !deckHas(inDeck, row.n) && fastNames.length + (isFast(db, row) ? 1 : 0) > caps.fm) {
      reasons.push(`Fast mana: Bracket ${bracket} allows ${caps.fm}. Sol Ring is not on this list.`);
    }
    if ((row.m || []).includes("mld") && caps.noMld) reasons.push(`Mass land denial is outside Bracket ${bracket}.`);
    if (kalamax && KALAMAX_NEVER.some((name) => norm(name) === norm(row.n) || norm(name) === norm(front(row.n)))) {
      reasons.push("Not suggested for Kalamax.");
    }
    if (commanders.some((cmd) => norm(cmd.n) === "trostani, selesnya's voice") && norm(row.n) === "archangel of thune") {
      reasons.push("Three-card infinite with Trostani, Selesnya's Voice and one more creature, such as Scurry Oak.");
    }
    if ((row.m || []).includes("extra_turn") && caps.oneExtra) {
      reasons.push("Extra-turn spell. Brackets 1–3 do not suggest extra turns.");
    }
    if (caps.noTwoCard) {
      const blocked = blockHits(db, row, inDeck, deckRows);
      reasons.push(...blocked.reasons);
      warnings.push(...blocked.warnings);
      for (const hit of scored.loops) {
        reasons.push(`Loop a tutor would finish with ${hit.present.join(" + ")} (${(hit.combo.produces && hit.combo.produces[0]) || "combo"}).`);
      }
    }
    for (const note of scored.trapNotes) {
      if (scored.trap === 0) reasons.push(note);
      else if (/one more card|Modal wipe/i.test(note)) warnings.push(note);
    }
    if (!scored.reason && !reasons.length) reasons.push("No specific reason tied to this deck.");
    return { reasons: [...new Set(reasons)], warnings };
  }

  const passed = [];
  const excluded = [];
  for (const card of db.cards) {
    if (card.basic) continue;
    if (String(card.t).includes("Basic")) continue;
    if (SKIP_REC(card)) continue;
    if (isBanned(db, card)) continue;
    if ([...(card.ci || "")].some((ch) => !deckIdentity.has(ch))) continue;
    if (deckHas(inDeck, card.n) || maybeKeys.has(norm(card.n)) || maybeKeys.has(norm(front(card.n))) || sideKeys.has(norm(card.n)) || sideKeys.has(norm(front(card.n)))) continue;
    const scored = scoreCard(card);
    const onTheme = !!scored.themeHit;
    if (!scored.reason && !onTheme && scored.trap !== 0 && !scored.two.length && !scored.loops.length) continue;
    passed.push({ card, scored });
  }
  passed.sort((a, b) => b.scored.score - a.scored.score || (a.card.k || 1e9) - (b.card.k || 1e9));

  const accepted = [];
  const gcSwapPool = [];
  let gcAccepted = 0;
  let fmAccepted = 0;
  const gcBudget = gcNames.length === 0 ? Math.min(1, caps.gc) : caps.gc;
  const acceptedNames = new Set();
  const kalamaxNever = (card) => kalamax && KALAMAX_NEVER.some((name) => norm(name) === norm(card.n) || norm(name) === norm(front(card.n)));
  const acceptCap = Math.max(1, Math.floor(top * 0.2));
  const acceptRoleN = {};
  for (const item of passed) {
    const listFull = accepted.length >= top;
    const watch = isFast(db, item.card) || isGc(db, item.card) || (item.card.m || []).includes("mld") || (item.card.m || []).includes("extra_turn");
    if (listFull && !watch) continue;
    const gateResult = gate(item.card, item.scored);
    if (caps.noTwoCard && acceptedNames.size) {
      const listed = blockHits(db, item.card, acceptedNames, deckRows);
      gateResult.reasons.push(...listed.reasons.map((reason) => reason.replace(/\.$/, ", which this list would also add.")));
      gateResult.warnings.push(...listed.warnings);
    }
    if (isGc(db, item.card) && !deckHas(inDeck, item.card.n) && gcNames.length + gcAccepted >= gcBudget && !gateResult.reasons.some((reason) => /Game Changer/.test(reason))) {
      gateResult.reasons.push(`Game Changer (${gcCategory(db, item.card)}): the deck and this list already use ${gcNames.length + gcAccepted} of ${caps.gc}.`);
    }
    if (isFast(db, item.card) && !deckHas(inDeck, item.card.n) && fastNames.length + fmAccepted >= caps.fm && !gateResult.reasons.some((reason) => /Fast mana/.test(reason))) {
      gateResult.reasons.push(`Fast mana: Bracket ${bracket} allows ${caps.fm}. Sol Ring is not on this list.`);
    }
    if (gateResult.reasons.length) {
      const onlyCap = gateResult.reasons.every((reason) => /Game Changer/.test(reason));
      if (onlyCap && gcNames.length > 0 && gcNames.length >= caps.gc && !kalamaxNever(item.card)) gcSwapPool.push(item);
      else if (excluded.length < 80 && (item.scored.score >= 25 || gateResult.reasons.some((reason) => /Two-card combo|Fast mana|Loop a tutor|Not suggested for Kalamax|Extra-turn/.test(reason)))) {
        excluded.push({ name: item.card.n, score: Math.round(item.scored.score * 10) / 10, reasons: gateResult.reasons });
      }
      continue;
    }
    if (listFull) continue;
    const acceptRole = item.scored.primaryRole || item.card.pr || "other";
    if ((acceptRoleN[acceptRole] || 0) >= acceptCap) continue;
    accepted.push({ ...item, warnings: gateResult.warnings });
    acceptRoleN[acceptRole] = (acceptRoleN[acceptRole] || 0) + 1;
    acceptedNames.add(norm(item.card.n));
    acceptedNames.add(norm(front(item.card.n)));
    if (isGc(db, item.card)) gcAccepted += 1;
    if (isFast(db, item.card)) fmAccepted += 1;
  }
  const excludedNames = new Set(excluded.map((row) => row.name));
  if (caps.noTwoCard) {
    for (const item of passed) {
      if (excludedNames.has(item.card.n)) continue;
      if (accepted.some((row) => row.card.n === item.card.n)) continue;
      const hit = blockHits(db, item.card, inDeck, deckRows);
      if (!hit.reasons.length) continue;
      excludedNames.add(item.card.n);
      excluded.push({
        name: item.card.n,
        score: Math.round(item.scored.score * 10) / 10,
        reasons: hit.reasons,
      });
    }
  }

  if (gcNames.length > 0 && gcNames.length >= caps.gc) {
    for (const item of passed) {
      if (!isGc(db, item.card) || deckHas(inDeck, item.card.n) || kalamaxNever(item.card)) continue;
      const reasons = gate(item.card, item.scored).reasons;
      if (reasons.length && reasons.every((reason) => /Game Changer/.test(reason))) gcSwapPool.push(item);
    }
  }
  const planRoles = new Set();
  if (wantsCopy) for (const role of ["copy", "counterspell", "draw", "ramp"]) planRoles.add(roleId(role));
  if (focusIds.has("landfall") || focusIds.has("lands_matter")) planRoles.add("ramp");
  if (focusIds.has("aristocrats_sacrifice") || focusIds.has("tokens") || focusIds.has("death_trigger")) {
    planRoles.add("token_maker");
    planRoles.add("payoff");
  }
  if (focusIds.has("voltron_equipment_auras") || focusIds.has("equipment") || focusIds.has("auras")) {
    planRoles.add("voltron_wincon");
    planRoles.add("protection");
  }
  if (focusIds.has("blink")) planRoles.add("blink");
  if (focusIds.has("graveyard_reanimator") || focusIds.has("self_mill")) {
    planRoles.add("recursion");
    planRoles.add("removal");
    planRoles.add("draw");
  }
  const roleN = {};
  const chosen = [];
  const pool = accepted.slice();
  const roleCap = Math.max(1, Math.floor(top * 0.2));
  const pickRole = (item) => item.scored.primaryRole || item.card.pr || "other";
  while (chosen.length < top && pool.length) {
    let best = -1;
    let bestScore = -Infinity;
    const window = Math.min(pool.length, 80);
    for (let i = 0; i < window; i++) {
      const role = pickRole(pool[i]);
      if ((roleN[role] || 0) >= roleCap) continue;
      const room = planRoles.has(role) ? 8 : 4;
      const extra = Math.max(0, (roleN[role] || 0) - room);
      const value = pool[i].scored.score - extra * 4;
      if (value > bestScore) {
        bestScore = value;
        best = i;
      }
    }
    if (best < 0) {
      best = pool.findIndex((item) => (roleN[pickRole(item)] || 0) < roleCap);
      if (best < 0) break;
    }
    const [pick] = pool.splice(best, 1);
    const role = pickRole(pick);
    roleN[role] = (roleN[role] || 0) + 1;
    chosen.push(pick);
  }

  function fmt(rank, pick) {
    const row = pick.card;
    const s = pick.scored;
    const e = s.e;
    return {
      rank,
      name: row.n,
      score: Math.round(s.score * 10) / 10,
      reason: s.reason,
      judgment: "judgment, not test-proven",
      roles: s.primaryRole === "blink" ? ["blink"] : (row.r || []).slice(),
      primary_role: s.primaryRole || row.pr || "other",
      tier: tierForRank(rank),
      themes: s.mechanicThemes.map(themeLabel).concat(s.tribal.map((sub) => `${sub.toLowerCase()} tribal`)),
      components: Object.fromEntries(Object.entries(s.comps).map(([key, value]) => [key, Math.round(value * 1000) / 1000])),
      edhrec: e ? {
        inclusion: Math.round(e.inclusion * 10000) / 10000,
        synergy: Math.round((e.synergy || 0) * 10000) / 10000,
        num_decks: e.num_decks,
        potential_decks: e.potential_decks,
        lift: e.lift == null ? null : Math.round(e.lift * 100) / 100,
      } : null,
      combo: s.combo,
      is_game_changer: isGc(db, row),
      warnings: pick.warnings || [],
      mana_cost: row.c || "",
      cmc: row.v || 0,
      type_line: row.t || "",
      color_identity: [...(row.ci || "")],
      oracle_id: row.o || "",
      edhrec_rank: row.k || null,
      price_usd: row.p,
      scryfall_uri: `https://scryfall.com/search?q=${encodeURIComponent(`!"${front(row.n)}"`)}&unique=cards`,
      image_url: `https://api.scryfall.com/cards/named?format=image&version=normal&exact=${encodeURIComponent(front(row.n))}`,
    };
  }

  const recs = chosen.map((pick, index) => fmt(index + 1, pick));
  if (haveEdh && recs.length > 1 && genericStapleName(recs[0].name)) {
    const idx = recs.findIndex((card, index) => index > 0 && !genericStapleName(card.name) && ((card.components.theme || 0) >= 0.35 || (card.edhrec && card.edhrec.synergy >= 0.1)));
    if (idx > 0) {
      const [top] = recs.splice(idx, 1);
      recs.unshift(top);
      recs.forEach((card, index) => { card.rank = index + 1; card.tier = tierForRank(index + 1); });
    }
  }
  recs.forEach((card, index) => { card.rank = index + 1; card.tier = tierForRank(index + 1); });
  const keptRecs = [];
  let fmUsed = new Set(fastNames.map(norm)).size;
  for (const card of recs) {
    const row = lookup(db, card.name);
    if (row && isFast(db, row) && fmUsed >= caps.fm) {
      if (!excludedNames.has(card.name)) {
        excludedNames.add(card.name);
        excluded.push({ name: card.name, score: card.score, reasons: [`Fast mana: Bracket ${bracket} allows ${caps.fm}. Sol Ring is not on this list.`] });
      }
      continue;
    }
    if (row && isFast(db, row)) fmUsed += 1;
    keptRecs.push(card);
  }
  recs.length = 0;
  keptRecs.forEach((card, index) => {
    card.rank = index + 1;
    card.tier = tierForRank(index + 1);
    recs.push(card);
  });

  const spellPlan = wantsCopy;
  const stapleTable = (db.staples && db.staples.cards) || {};
  const pageSmall = !haveEdh || (db.edhrec.card_count || 0) < 400;
  const stapleBreadth = (row) => {
    const hit = stapleTable[norm(row.n)] || stapleTable[norm(front(row.n))];
    return hit ? hit.breadth || 0 : 0;
  };
  const roleGap = (role) => {
    const info = gaps[roleId(role)] || gaps[role];
    return info && typeof info.gap === "number" ? info.gap : 0;
  };
  const themeIds = new Set(jeff.themes.filter((theme) => theme.weight >= 0.7).slice(0, 2).map((theme) => themeId(theme.id)));
  const aristocrats = leadIds.has("aristocrats_sacrifice") || leadIds.has("death_trigger");
  const fillsPlan = (row) => {
    if (planRoles.has(roleId(row.pr)) || (row.r || []).some((role) => planRoles.has(roleId(role)))) return true;
    if ((row.th || []).some((id) => themeIds.has(themeId(id)))) return true;
    const typeFront = String(row.t || "").split(" — ")[0];
    if (spellPlan && /\bInstant\b/.test(typeFront)) return true;
    if (spellPlan && ((row.m || []).includes("spell_copy") || (row.m || []).includes("spell_cast_trigger"))) return true;
    if (spellPlan && /instant (or|and) sorcery/i.test(row.ot || "")) return true;
    if (aristocrats && ((row.m || []).includes("sacrifice") || (row.m || []).includes("death_trigger"))) return true;
    return false;
  };
  const underCount = (row) => [row.pr, ...(row.r || [])].some((role) => roleGap(role) > 0);
  const meaningfullyOver = (role) => {
    const info = gaps[roleId(role)] || gaps[role];
    if (!info || !info.target) return false;
    return info.gap <= -0.35 || (info.have - info.target) >= 4;
  };
  const cutPool = [];
  for (const entry of mainRows) {
    const row = entry.row;
    if (String(row.t).includes("Land")) continue;
    if (keepers.has(norm(row.n)) || keepers.has(norm(front(row.n)))) continue;
    if (CUT_PROTECT.has(norm(row.n)) || CUT_PROTECT.has(norm(front(row.n)))) continue;
    if (comboCardKeys.has(norm(row.n)) || comboCardKeys.has(norm(front(row.n)))) continue;
    if (focusIds.has("blink") && ((row.th || []).includes("blink") || presentationRole(row) === "blink")) continue;
    if (kalamax && (row.pr === "counterspell" || (row.r || []).includes("counterspell"))) continue;
    if (constraints.wantsTapped && (row.m || []).includes("tap_creature")) continue;
    const cats = (entry.categories || []).join(" ").toLowerCase();
    if (/copy|engine/.test(cats)) continue;
    if (stapleBreadth(row) >= 0.45) continue;
    if (underCount(row) || fillsPlan(row)) continue;
    const gapInfo = gaps[roleId(row.pr)] || { have: primary[bareId(row.pr)] || 0, target: 0, gap: 0 };
    const noPlanRole = (row.pr || "other") === "other";
    if (!noPlanRole && !meaningfullyOver(row.pr)) continue;
    if (noPlanRole && gapInfo.gap > 0) continue;
    const scored = scoreCard(row, true);
    cutPool.push({ row, gapInfo, scored, noPlanRole });
  }
  cutPool.sort((a, b) => {
    if (a.gapInfo.gap !== b.gapInfo.gap) return a.gapInfo.gap - b.gapInfo.gap;
    if (!pageSmall && a.scored.e && b.scored.e && a.scored.e.inclusion !== b.scored.e.inclusion) {
      return a.scored.e.inclusion - b.scored.e.inclusion;
    }
    return (b.row.v || 0) - (a.row.v || 0);
  });
  const cuts = cutPool.slice(0, cutN).map((item) => {
    const label = ROLE_LABEL[item.row.pr] || "cards in this role";
    const reason = item.noPlanRole
      ? "This card has no role in the plan."
      : `The deck already has ${item.gapInfo.have} ${label} (a typical list has about ${item.gapInfo.target}). That is more than a typical list, so this is surplus.`;
    return {
      name: item.row.n,
      roles: item.row.r || [],
      primary_role: item.row.pr || "other",
      reason,
    };
  });
  const cutNote = cuts.length ? "" : "No cut stands out. Nothing in the deck is surplus to the plan and also weak enough to drop.";
  recs.forEach((rec) => {
    const same = cuts.find((cut) => cut.primary_role === rec.primary_role || (cut.roles || []).includes(rec.primary_role));
    if (same) rec.suggested_cut = same.name;
  });

  const roleCounts = {};
  for (const [role, have] of Object.entries(primary)) {
    const key = bareId(role);
    const info = gaps[roleId(key)] || gaps[key];
    roleCounts[key] = { have, target: (info && info.target) || null, gap: info ? info.gap : null };
  }
  for (const [role, info] of Object.entries(gaps)) roleCounts[bareId(role)] = info;

  return {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    deck: {
      id: deck.id || "",
      name: deck.name || commanders.map((row) => row.n).join(" + "),
      url: deck.url || "",
      commanders: commanders.map((row) => row.n),
      color_identity: [...deckIdentity],
      bracket_assumed: bracket,
      bracket_detected: detected,
      nonland_avg_cmc: Math.round(avgCmc * 100) / 100,
      main_deck_cards: mainQty,
      game_changers_in_deck: gcNames.length,
      game_changers: gcNames,
      fast_mana: [...new Set(fastNames)],
      unmatched_cards: unmatched,
      scryfall_flag_disagrees: disagree,
      role_counts: roleCounts,
      primary_counts: primary,
      themes: jeff.themes,
      tribes: [...tribe].sort(),
      plan: planSentence(commanders[0], constraints, themeW),
      maybeboard: maybeNames,
      sideboard: sideNames,
      bracket_combos: [...new Set(comboPairs)],
      bracket_reason: bracketReason(detected, summaryBits, [...new Set(comboPairs)]),
    },
    weights: W,
    sources: {
      edhrec: haveEdh ? {
        slug: db.edhrec.slug,
        total_decks: db.edhrec.total_decks,
        cards_listed: db.edhrec.card_count,
        fetched_at: db.edhrec.fetched_at,
      } : null,
      cards: "data/cards_slim.json.gz (Scryfall oracle cards + oracle tags, nightly snapshot)",
      combos: "data/block2.json.gz is the Bracket 1–3 two-card block. data/pairs.json.gz is the combo bonus only: popular combos that win the game.",
      bracket_rules: "data/game_changers.json, fast_mana.json, banned.json (WotC Dec 14 2026)",
      roles: "data/role_rules.json with Scryfall oracle tags",
      judgment: "judgment, not test-proven",
    },
    recommendations: recs,
    excluded_by_bracket_check: excluded,
    gc_swaps: gcSwapPool
      .filter((item, index, list) => list.findIndex((other) => other.card.n === item.card.n) === index)
      .sort((a, b) => b.scored.score - a.scored.score)
      .slice(0, 16)
      .map((item) => {
        const card = fmt(0, { ...item, warnings: [] });
        card.swap_for = gcNames.slice();
        card.reason = "Swap for one of your Game Changers (" + gcNames.join(", ") + "). " + card.reason;
        return card;
      }),
    cut_candidates: cuts,
    cut_note: cutNote,
  };
}

function dedupedThemes(themeW) {
  const seen = new Set();
  const out = [];
  const rows = Object.entries(themeW).sort((a, b) => b[1] - a[1]);
  for (const [id, weight] of rows) {
    if (id.startsWith("is_") || id === "tap_creature" || id === "symmetric_wipe") continue;
    const label = themeLabel(id);
    if (seen.has(label)) continue;
    seen.add(label);
    out.push({ id, label, weight: Math.round(weight * 100) / 100 });
  }
  return out;
}

function bracketReason(bracket, summary, combos) {
  const bits = [];
  if ((summary.game_changers || 0) > 6) bits.push(`${summary.game_changers} Game Changers (Bracket 4 allows 6)`);
  if ((summary.fast_mana || 0) > 3) bits.push(`${summary.fast_mana} fast mana cards (Bracket 4 allows 3)`);
  if ((summary.mass_land_denial || 0) > 0) bits.push("mass land denial");
  if (bracket === 4 && (summary.two_card_combos || 0) > 0 && combos.length) bits.push("two-card combos: " + combos.slice(0, 6).join("; "));
  if (bracket === 4 && (summary.fast_mana || 0) > 0 && (summary.fast_mana || 0) <= 3) bits.push(`${summary.fast_mana} fast mana card${summary.fast_mana === 1 ? "" : "s"}`);
  if (bracket === 4 && (summary.game_changers || 0) > 3 && (summary.game_changers || 0) <= 6) bits.push(`${summary.game_changers} Game Changers`);
  if (!bits.length) return "";
  return `Bracket ${bracket} because of ${bits.join(", ")}.`;
}

function planSentence(commander, constraints, themeW) {
  const name = front(commander.n);
  const themes = Object.entries(themeW)
    .filter(([id]) => !id.startsWith("is_") && id !== "tap_creature")
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([id]) => themeLabel(id));
  const bits = [];
  if (constraints.copiesInstant && constraints.wantsTapped) {
    bits.push(`${name} copies the first instant each turn while tapped, and grows when a spell is copied`);
  } else if (commander.ot) {
    const line = commander.ot.split("\n").map((part) => part.trim()).filter(Boolean)[0];
    if (line) bits.push(line.replace(/\s+/g, " "));
  }
  if (themes.length) bits.push(`the list leans on ${themes.join(", ")}`);
  return bits.join("; ") + ".";
}

function SKIP_REC(card) {
  return card.layout === "token" || /Token/.test(card.t || "");
}
