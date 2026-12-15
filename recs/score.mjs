/**
 * Client-side port of the deck recommender scorer.
 * Card roles and mechanics are already on the slim index. This file only scores.
 *
 * schema_version 1. Scores are judgment, not test-proven.
 */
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
  utility_land: "utility lands",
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
const KALAMAX_KEEPERS = ["Test of Priorities", "Signal the Clans", "The Reaver Cleaver"];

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

export function parseDeckText(text) {
  const commanders = [];
  const cards = [];
  let section = "main";
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line0 = raw.trim();
    if (!line0) continue;
    const head = line0.match(/^(?:\/\/|#)\s*(.+)$/);
    if (head || line0.startsWith("[")) {
      const hdr = (head ? head[1] : line0.replace(/^\[|\]$/g, "")).trim().toLowerCase();
      if (hdr.startsWith("commander")) section = "commander";
      else if (hdr === "sideboard" || hdr === "maybeboard" || hdr === "maybe") section = "skip";
      else section = "main";
      continue;
    }
    if (section === "skip") continue;
    let line = line0;
    const isCmdr = section === "commander" || /\*CMDR\*/i.test(line);
    line = line.replace(/\*CMDR\*/ig, " ").trim();
    const mm = line.match(/^(\d+)\s*x?\s+(.+)$/i);
    let qty = 1;
    let name = line;
    if (mm) {
      qty = Number(mm[1]);
      name = mm[2];
    }
    name = name.replace(/\s*\([A-Za-z0-9]{2,8}\)\s*[\w*-]*\s*$/, "").split("|")[0].trim();
    if (!name || /^[-=]{3,}$/.test(name)) continue;
    (isCmdr ? commanders : cards).push({ name, qty: qty > 0 ? qty : 1 });
  }
  return { commanders, cards };
}

function syntheticBasic(name) {
  const clean = name.replace(/^snow-covered\s+/i, "");
  const ci = { plains: "W", island: "U", swamp: "B", mountain: "R", forest: "G", wastes: "" }[clean.toLowerCase()] || "";
  return {
    n: name, c: "", v: 0, t: `Basic Land — ${clean}`, ci, r: ["land"], pr: "land",
    m: [], s: [clean], k: 0, gc: 0, o: "", p: null, basic: true,
  };
}

export function indexData({ cards, combos, edhrec, gameChangers, fastMana, banned, meta }) {
  const byName = new Map();
  for (const card of cards) {
    byName.set(norm(card.n), card);
    const f = norm(front(card.n));
    if (!byName.has(f)) byName.set(f, card);
  }
  const combosByName = new Map();
  for (const row of combos) {
    const [names, produces, pop, id] = row;
    const combo = { names, produces: produces || [], pop: pop || 0, id, n: names.length };
    for (const name of names) {
      const key = norm(name);
      let list = combosByName.get(key);
      if (!list) {
        list = [];
        combosByName.set(key, list);
      }
      list.push(combo);
      const fk = norm(front(name));
      if (fk !== key) {
        let list2 = combosByName.get(fk);
        if (!list2) {
          list2 = [];
          combosByName.set(fk, list2);
        }
        list2.push(combo);
      }
    }
  }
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
  for (const name of [].concat(fastMana && fastMana.cards || [], fastMana && fastMana.also_blocked || [])) {
    if (norm(name) === "sol ring") continue;
    fast.add(norm(name));
    fast.add(norm(front(name)));
  }
  const ban = new Set();
  for (const name of (banned && banned.cards) || []) {
    ban.add(norm(name));
    ban.add(norm(front(name)));
  }
  return { cards, byName, combosByName, edhrec: edhrec || null, edhBy, gc, fast, ban, meta: meta || {} };
}

function lookup(db, name) {
  return db.byName.get(norm(name)) || db.byName.get(norm(front(name))) || (BASIC.test(name) ? syntheticBasic(name) : null);
}
function deckHas(names, name) {
  return names.has(norm(name)) || names.has(norm(front(name)));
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
  if (summary.fast_mana > 0 || summary.two_card_combos > 0 || summary.game_changers > 3 || summary.extra_turns > 1 || summary.mass_land_denial > 0) return 4;
  if (summary.game_changers > 0) return 3;
  if (summary.game_changers === 0 && summary.fast_mana === 0 && summary.two_card_combos === 0) return 2;
  return 3;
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

function comboCounts(combo, leadIds) {
  if ((combo.pop || 0) < 800) return false;
  const blob = (combo.produces || []).join(" | ").toLowerCase();
  if (/win the game|infinite damage|infinite lifeloss|infinite mill|infinite combat|infinite turns|each opponent loses/.test(blob)) return true;
  if (/infinite mana|landfall/.test(blob) && leadIds && leadIds.has("landfall")) return true;
  return false;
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
  if (!parts.length) return "";
  const specific = parts.some((part) => !part.startsWith("In "));
  if (!specific) return "";
  let text = parts.slice(0, 3).join("; ");
  return text.charAt(0).toUpperCase() + text.slice(1) + ".";
}

function combosFor(db, card, inDeck) {
  const self = new Set([norm(card.n), norm(front(card.n))]);
  const list = db.combosByName.get(norm(card.n)) || db.combosByName.get(norm(front(card.n))) || [];
  const two = [];
  const loops = [];
  const near = [];
  const seen = new Set();
  for (const combo of list) {
    const seenId = combo.id || combo.names.join("|");
    if (seen.has(seenId)) continue;
    seen.add(seenId);
    const others = combo.names.filter((name) => !self.has(norm(name)) && !self.has(norm(front(name))));
    if (others.length !== combo.n - 1) continue;
    const present = others.filter((name) => deckHas(inDeck, name));
    if (present.length !== others.length) continue;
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
  return { two, loops, near };
}

export function recommend(deck, db, options = {}) {
  const top = options.top || 120;
  const cutN = options.cuts == null ? 10 : options.cuts;
  const commanders = (deck.commanders || []).map((name) => lookup(db, name)).filter(Boolean);
  if (!commanders.length) {
    return { error: "No commander in that list. Put the commander under a Commander heading, or add *CMDR* after the name." };
  }
  const missingCmd = (deck.commanders || []).filter((name) => !lookup(db, name));
  const mainRows = [];
  const unmatched = missingCmd.slice();
  const commanderKeys = new Set((deck.commanders || []).flatMap((name) => [norm(name), norm(front(name))]));
  for (const entry of deck.cards || []) {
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

  let twoInDeck = 0;
  const pairSeen = new Set();
  for (const row of allRows) {
    const hits = combosFor(db, row, inDeck);
    for (const hit of hits.two) {
      const id = hit.combo.id;
      if (pairSeen.has(id)) continue;
      pairSeen.add(id);
      twoInDeck += 1;
    }
  }

  const summaryBits = {
    game_changers: gcNames.length,
    fast_mana: new Set(fastNames.map(norm)).size,
    two_card_combos: twoInDeck,
    extra_turns: new Set(extraNames.map(norm)).size,
    mass_land_denial: new Set(mldNames.map(norm)).size,
  };
  const detected = detectBracket(summaryBits);
  const bracket = options.bracket || detected;
  const caps = bracketCaps(bracket);

  const leads = leadThemes(oracle);
  const leadIds = new Set(leads.map((item) => item.id));
  const targets = Object.assign({ token_maker: 6, payoff: 3, voltron_wincon: 3, copy: 4, storm: 1, wipe: 2 }, ROLE_TARGETS);
  let landTarget = LAND_TARGET;
  if (leadIds.has("landfall")) {
    landTarget = 40;
    targets.ramp = 12;
    targets.draw = 12;
    targets.removal = 8;
    targets.wipe = 2;
    targets.payoff = 4;
  }
  if (leadIds.has("tokens") || leadIds.has("death_trigger")) {
    targets.token_maker = 8;
    targets.wipe = 1;
    targets.payoff = 5;
  }
  if (leadIds.has("auras") || leadIds.has("equipment")) {
    targets.voltron_wincon = 8;
    targets.protection = 2;
  }
  if (leadIds.has("spell_copy")) {
    targets.copy = 6;
    targets.counterspell = 3;
  }
  const gaps = {};
  for (const [role, target] of Object.entries(targets)) {
    if (role === "counterspell" && !deckIdentity.has("U")) continue;
    const have = primary[role] || 0;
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
  const haveEdh = !!(db.edhrec && db.edhrec.cards && db.edhrec.cards.length);
  const W = { ...WEIGHTS };
  if (!haveEdh) {
    const extra = W.edhrec;
    W.edhrec = 0;
    for (const key of ["role_fit", "theme", "popularity"]) W[key] += extra / 3;
  }
  const weightSum = Object.values(W).reduce((a, b) => a + b, 0);

  const short = front(commanders[0].n).split(",")[0];
  const ctx = { short, gaps, constraints, themeW };

  function scoreCard(row) {
    const e = haveEdh ? (db.edhBy.get(norm(row.n)) || db.edhBy.get(norm(front(row.n))) || null) : null;
    const pp = popPrior(row.k);
    const ec = edhrecComponent(e);
    const edhVal = ec == null ? EDHREC_UNKNOWN * pp : ec;
    const fills = [];
    const primaryRole = row.pr || "other";
    if (gaps[primaryRole] && gaps[primaryRole].gap > 0) {
      const g = gaps[primaryRole];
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
    rf = clamp(rf) * (0.35 + 0.65 * Math.max(ec || 0, pp));
    const ms = (row.m || []).filter((mech) => themeW[mech]);
    let tw = 1;
    for (const mech of ms) tw *= (1 - themeW[mech]);
    let th = 1 - tw;
    if (constraints.instantOnly && /\bSorcery\b/.test(String(row.t).split(" — ")[0]) && !/\bInstant\b/.test(String(row.t).split(" — ")[0])) {
      th *= 0.35;
    }
    const tribal = (String(row.t).includes("Creature") ? (row.s || []).filter((sub) => tribe.has(sub)) : []);
    if (tribal.length) th = 1 - (1 - th) * 0.5;
    const found = combosFor(db, row, inDeck);
    let cs = 0;
    let comboInfo = null;
    const pool = found.near.filter((hit) => comboCounts(hit.combo, leadIds));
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
    const comps = { edhrec: edhVal, role_fit: rf, theme: th, combo: cs, popularity: pp, curve: cv };
    const raw = Object.keys(W).reduce((sum, key) => sum + W[key] * comps[key], 0);
    let score = clamp(raw / (weightSum * 0.80)) * 100;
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
    score *= trap;
    const mechanicThemes = ms.slice().sort((a, b) => (themeW[b] || 0) - (themeW[a] || 0));
    const reason = buildReason(row, { e, fills, mechanicThemes, combo: comboInfo }, ctx);
    return { score, comps, e, fills, mechanicThemes, tribal, combo: comboInfo, trap, trapNotes, reason, two: found.two, loops: found.loops };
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
    if ((row.m || []).includes("extra_turn") && caps.oneExtra) {
      if (extraNames.length >= 1) reasons.push("Extra-turn spell. The deck already has one, and this bracket doesn't chain extra turns.");
      else warnings.push("Extra-turn spell. This bracket is one extra turn, not a chain.");
    }
    if (caps.noTwoCard) {
      for (const hit of scored.two) {
        reasons.push(`Two-card combo with ${hit.present.join(" + ")} (${(hit.combo.produces && hit.combo.produces[0]) || "combo listed by Commander Spellbook"}).`);
      }
      for (const hit of scored.loops) {
        reasons.push(`Loop a tutor would finish with ${hit.present.join(" + ")} (${(hit.combo.produces && hit.combo.produces[0]) || "combo"}).`);
      }
    }
    for (const note of scored.trapNotes) {
      if (scored.trap === 0) reasons.push(note);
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
    if (deckHas(inDeck, card.n)) continue;
    const scored = scoreCard(card);
    if (!scored.reason && scored.trap !== 0 && !scored.two.length && !scored.loops.length) continue;
    passed.push({ card, scored });
  }
  passed.sort((a, b) => b.scored.score - a.scored.score || (a.card.k || 1e9) - (b.card.k || 1e9));

  const accepted = [];
  const gcSwapPool = [];
  for (const item of passed) {
    if (accepted.length >= Math.max(top, 150) && excluded.length >= 60) break;
    const gateResult = gate(item.card, item.scored);
    if (gateResult.reasons.length) {
      const onlyCap = gateResult.reasons.every((reason) => /Game Changer/.test(reason));
      if (onlyCap && gcNames.length >= caps.gc) {
        gcSwapPool.push(item);
      } else if (excluded.length < 80 && (item.scored.score >= 25 || gateResult.reasons.some((reason) => /Two-card combo|Fast mana|Loop a tutor/.test(reason)))) {
        excluded.push({ name: item.card.n, score: Math.round(item.scored.score * 10) / 10, reasons: gateResult.reasons });
      }
      continue;
    }
    if (accepted.length < 400) accepted.push({ ...item, warnings: gateResult.warnings });
  }
  const excludedNames = new Set(excluded.map((row) => row.name));
  if (caps.noTwoCard) {
    for (const item of passed) {
      if (!item.scored.two.length || excludedNames.has(item.card.n)) continue;
      if (accepted.some((row) => row.card.n === item.card.n)) continue;
      excludedNames.add(item.card.n);
      excluded.push({
        name: item.card.n,
        score: Math.round(item.scored.score * 10) / 10,
        reasons: item.scored.two.map((hit) => "Two-card combo with " + hit.present.join(" + ") + " (" + ((hit.combo.produces && hit.combo.produces[0]) || "Commander Spellbook") + ")."),
      });
    }
  }

  const roleN = {};
  const chosen = [];
  const pool = accepted.slice();
  while (chosen.length < top && pool.length) {
    let best = 0;
    let bestScore = -Infinity;
    const window = Math.min(pool.length, 50);
    for (let i = 0; i < window; i++) {
      const role = pool[i].card.pr || "other";
      const extra = Math.max(0, (roleN[role] || 0) - 12);
      const value = pool[i].scored.score - extra * 5;
      if (value > bestScore) {
        bestScore = value;
        best = i;
      }
    }
    const [pick] = pool.splice(best, 1);
    const role = pick.card.pr || "other";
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
      roles: (row.r || []).slice(),
      primary_role: row.pr || "other",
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
  for (const card of db.cards) {
    if (!isFast(db, card)) continue;
    if (norm(card.n) === "sol ring") continue;
    if ([...(card.ci || "")].some((ch) => !deckIdentity.has(ch))) continue;
    if (deckHas(inDeck, card.n) || excludedNames.has(card.n)) continue;
    excludedNames.add(card.n);
    excluded.push({ name: card.n, score: 0, reasons: ["Fast mana permanent. Only Sol Ring is allowed."] });
  }

  const cutPool = [];
  for (const entry of mainRows) {
    const row = entry.row;
    if (String(row.t).includes("Land")) continue;
    if (keepers.has(norm(row.n)) || keepers.has(norm(front(row.n)))) continue;
    if (constraints.wantsTapped && (row.m || []).includes("tap_creature")) continue;
    const cats = (entry.categories || []).join(" ").toLowerCase();
    if (/copy|engine/.test(cats)) continue;
    if ((constraints.copiesInstant || leadIds.has("spell_copy")) && (row.pr === "copy" || (row.r || []).includes("copy"))) continue;
    const s = scoreCard(row);
    const keep = 0.55 * s.comps.edhrec + 0.25 * s.comps.theme + 0.10 * s.comps.popularity + 0.10 * clamp(((row.r || []).length) / 3);
    cutPool.push({ keep, row, s });
  }
  cutPool.sort((a, b) => a.keep - b.keep);
  const cuts = cutPool.slice(0, cutN).map((item) => ({
    name: item.row.n,
    keep_value: Math.round(item.keep * 1000) / 1000,
    roles: item.row.r || [],
    edhrec_inclusion: item.s.e ? Math.round(item.s.e.inclusion * 10000) / 10000 : null,
    reason: (item.s.e
      ? `Only in ${Math.round(item.s.e.inclusion * 100)}% of ${short} decks`
      : `Not on the EDHREC page for ${short} (unknown, not necessarily bad)`)
      + (item.s.comps.theme < 0.1 ? "; no strong theme link" : "") + ".",
  }));
  recs.forEach((rec, index) => {
    if (cuts.length) rec.suggested_cut = cuts[index % cuts.length].name;
  });

  const roleCounts = {};
  for (const [role, have] of Object.entries(primary)) {
    roleCounts[role] = { have, target: (gaps[role] && gaps[role].target) || null, gap: gaps[role] ? gaps[role].gap : null };
  }
  for (const [role, info] of Object.entries(gaps)) roleCounts[role] = info;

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
      themes: dedupedThemes(themeW),
      tribes: [...tribe].sort(),
      plan: planSentence(commanders[0], constraints, themeW),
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
      combos: "data/combos_slim.json.gz (Commander Spellbook bulk snapshot, 2-card combos and 3-card win loops). Live Spellbook is blocked in the browser.",
      bracket_rules: "data/game_changers.json, fast_mana.json, banned.json (WotC Dec 14 2026)",
      roles: "data/role_rules.json with Scryfall oracle tags",
      judgment: "judgment, not test-proven",
    },
    recommendations: recs,
    excluded_by_bracket_check: excluded,
    gc_swaps: gcSwapPool
      .sort((a, b) => b.scored.score - a.scored.score)
      .slice(0, 8)
      .map((item) => {
        const card = fmt(0, { ...item, warnings: [] });
        card.swap_for = gcNames.slice();
        card.reason = "Swap for one of your Game Changers (" + gcNames.join(", ") + "). " + card.reason;
        return card;
      }),
    cut_candidates: cuts,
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
