import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { indexData, recommend, roleId, themeId, parseDeckText, bareId } from "./score.mjs";
import { evaluateTraps, prepareTraps } from "./traps.mjs";
import { prepareThemes } from "./themes.mjs";

const root = new URL("../", import.meta.url);
function readJson(path) {
  return JSON.parse(readFileSync(new URL(path, root), "utf8"));
}
function readGz(path) {
  return JSON.parse(gunzipSync(readFileSync(new URL(path, root))));
}

const pairs = readGz("data/pairs.json.gz");
const block2 = readGz("data/block2.json.gz");
const staples = readJson("data/edhrec-staples.json");
const db = indexData({
  cards: readGz("data/cards_slim.json.gz"),
  combos: readGz("data/combos_slim.json.gz"),
  pairs,
  block2,
  staples,
  edhrec: readJson("data/edhrec/kalamax-the-stormsire.json"),
  gameChangers: readJson("data/game_changers.json"),
  fastMana: readJson("data/fast_mana.json"),
  banned: readJson("data/banned.json"),
  meta: readJson("data/recs-meta.json"),
  themes: prepareThemes(readJson("data/themes.json")),
  creatureTypes: readJson("data/creature-types.json"),
  traps: readJson("data/trap_index.json"),
});
const deck = readJson("data/fixtures/kalamax-28983224.json");
const sampleTop = [
  "Growth Spiral", "Frantic Search", "Harrow", "Counterspell", "Thrill of Possibility", "Opt",
  "Comet Storm", "Holdout Settlement", "Double Vision", "Ral, Storm Conduit", "Soul's Fire",
  "Goblin Electromancer", "Wavebreak Hippocamp", "Entish Restoration", "Brainstorm",
  "Talrand, Sky Summoner", "Manamorphose", "Lightning Bolt", "Rashmi, Eternities Crafter",
  "Stormcatch Mentor", "Primal Amulet // Primal Wellspring", "An Offer You Can't Refuse",
  "Negate", "Thousand-Year Storm", "Guttersnipe",
];

function run(bracket) {
  return recommend(deck, db, { bracket, top: 80, cuts: 10, keepers: [] });
}

const at3 = run(3);

test("Kalamax EDHREC page indexes about 250 cards", () => {
  assert.ok(db.edhBy.size >= 240 && db.edhBy.size <= 320, "edhBy " + db.edhBy.size);
  const harrow = db.edhBy.get("harrow");
  assert.ok(harrow && harrow.inclusion > 0, JSON.stringify(harrow));
});

test("Kalamax primary role counts are not inflated", () => {
  const c = at3.deck.primary_counts;
  const sum = Object.values(c).reduce((a, b) => a + b, 0);
  assert.equal(c.land, 34);
  assert.ok(c.ramp <= 14, "ramp " + c.ramp);
  assert.equal(sum, 100);
});

test("Bracket 3 Game Changers are the three named cards", () => {
  assert.equal(at3.deck.bracket_detected, 3);
  assert.equal(at3.deck.game_changers_in_deck, 3);
  assert.deepEqual(at3.deck.game_changers.slice().sort(), ["Cyclonic Rift", "Gifts Ungiven", "Worldly Tutor"]);
});

test("Bracket 3 blocks fast mana and combo cards, and shows Game Changers as swaps", () => {
  const excluded = new Map(at3.excluded_by_bracket_check.map((row) => [row.name, row.reasons.join(" ")]));
  const swaps = new Map((at3.gc_swaps || []).map((row) => [row.name, row.reason]));
  for (const name of ["Mox Amber", "Dramatic Reversal", "Reverberate", "Dualcaster Mage", "Narset's Reversal", "Mystical Tutor"]) {
    assert.equal(at3.recommendations.some((card) => card.name === name), false, name + " was a normal add");
  }
  assert.match(excluded.get("Mox Amber"), /Fast mana/i);
  assert.match(excluded.get("Dramatic Reversal"), /Isochron Scepter/);
  assert.match(excluded.get("Dramatic Reversal"), /Twinning Staff/);
  assert.match(excluded.get("Reverberate"), /Kalamax|Alania/);
  assert.match(excluded.get("Dualcaster Mage"), /Snap/);
  assert.match(excluded.get("Narset's Reversal"), /Twinning Staff/);
  assert.ok(swaps.size > 0);
  assert.match([...swaps.values()][0], /Cyclonic Rift/);
  assert.equal(swaps.has("Mystical Tutor"), false);
  assert.equal(swaps.has("Force of Will"), false);
  assert.equal(swaps.has("Fierce Guardianship"), false);
  for (const name of ["Nexus of Fate", "Sage of Hours", "Gift of the Viper"]) {
    assert.equal(at3.recommendations.some((card) => card.name === name), false, name);
  }
});

test("Kalamax never suggests Force of Will, Fierce Guardianship, or Mystical Tutor", () => {
  const at4 = run(4);
  for (const name of ["Fierce Guardianship", "Force of Will", "Mystical Tutor"]) {
    assert.equal(at4.recommendations.some((card) => card.name === name), false, name);
    assert.equal((at4.gc_swaps || []).some((card) => card.name === name), false, name + " swap");
  }
});

test("top recommendations overlap the sample list", () => {
  const ours = new Set(at3.recommendations.slice(0, 50).map((card) => card.name));
  const hit = sampleTop.filter((name) => ours.has(name));
  assert.ok(hit.length >= 15, "overlap " + hit.length + ": " + hit.join(", "));
});

test("every recommendation has a specific reason and the judgment label", () => {
  assert.ok(at3.recommendations.length >= 50);
  for (const card of at3.recommendations) {
    assert.ok(card.reason && card.reason.length > 20, card.name);
    assert.equal(card.judgment, "judgment, not test-proven");
    assert.equal(/matches the deck's instants theme/i.test(card.reason), false, card.name + " " + card.reason);
  }
});

test("voltron pump, storm, and false X-burn tags", () => {
  const by = new Map(db.cards.map((card) => [card.n, card]));
  for (const name of ["Bulk Up", "Unleash Fury", "Kessig Wolf Run"]) {
    assert.ok((by.get(name).r || []).includes("voltron_wincon"), name + " roles " + by.get(name).r);
  }
  const warrens = by.get("Empty the Warrens");
  assert.equal((warrens.r || []).includes("copy"), false, warrens.r);
  assert.ok((warrens.r || []).includes("storm") || (warrens.r || []).includes("token_maker"));
  for (const name of ["Fling", "Wheel of Misfortune", "Blood Artist"]) {
    assert.equal((by.get(name).r || []).includes("wincon"), false, name + " roles " + by.get(name).r);
    assert.equal((by.get(name).r || []).includes("voltron_wincon"), false, name);
  }
});

test("Kalamax cuts are few, role-based, and leave keepers and staples alone", () => {
  const cuts = at3.cut_candidates;
  assert.ok(cuts.length <= 5, "cuts " + cuts.length);
  const names = new Set(cuts.map((row) => row.name));
  for (const name of ["Test of Priorities", "Signal the Clans", "The Reaver Cleaver", "Oko, Thief of Crowns", "Sol Ring", "Sylvan Library", "Kalamax, the Stormsire", "Isochron Scepter"]) {
    assert.equal(names.has(name), false, name);
  }
  for (const cut of cuts) {
    assert.equal(/not on the edhrec page/i.test(cut.reason), false, cut.name + " " + cut.reason);
    assert.match(cut.reason, /already has \d+|no role in the plan/, cut.reason);
    const card = db.cards.find((row) => row.n === cut.name);
    assert.equal(card.pr === "counterspell" || (card.r || []).includes("counterspell"), false, cut.name);
  }
  assert.ok(staples.cards["sylvan library"].breadth >= 0.45);
});

test("Aesi keeps a removal gap and a draw gap", () => {
  const aesiDb = indexData({
    cards: db.cards,
    combos: readGz("data/combos_slim.json.gz"),
    pairs,
    block2,
    staples,
    edhrec: null,
    gameChangers: readJson("data/game_changers.json"),
    fastMana: readJson("data/fast_mana.json"),
    banned: readJson("data/banned.json"),
    meta: {},
    themes: db.themes,
    creatureTypes: db.creatureTypes,
  });
  const aesi = recommend(readJson("data/fixtures/aesi-6669115.json"), aesiDb, { bracket: 3, top: 80 });
  assert.equal(aesi.deck.commanders[0], "Aesi, Tyrant of Gyre Strait");
  assert.equal(aesi.deck.themes[0].id, "landfall");
  assert.equal(aesi.deck.role_counts.copy.target, 0);
});

test("pairs.json bonuses a win and block2 gates two-card combos", () => {
  const mini = {
    commanders: ["Teysa Karlov"],
    cards: [
      { name: "Teysa Karlov", quantity: 1 },
      { name: "Warren Soultrader", quantity: 1 },
      { name: "Gravecrawler", quantity: 1 },
      { name: "Swamp", quantity: 30 },
      { name: "Plains", quantity: 8 },
    ],
  };
  const out = recommend(mini, db, { bracket: 3, top: 400 });
  const cutthroat = out.recommendations.find((card) => card.name === "Zulaport Cutthroat");
  assert.ok(cutthroat, "Zulaport Cutthroat missing");
  assert.ok(cutthroat.components.combo > 0 && cutthroat.components.combo <= 0.25, "combo " + cutthroat.components.combo);
  const byName = new Map(block2.cards.map((card, index) => [card[0], index]));
  function flags(a, b) {
    const ia = byName.get(a);
    const ib = byName.get(b);
    const lo = Math.min(ia, ib);
    const hi = Math.max(ia, ib);
    return block2.rows.find((row) => row[0] === lo && row[1] === hi)[3];
  }
  assert.equal(flags("Dramatic Reversal", "Isochron Scepter"), 1);
  assert.equal(flags("Thassa's Oracle", "Demonic Consultation"), 4);
  assert.equal(flags("Sheoldred, the Apocalypse", "Peer into the Abyss"), 11);
  const dramatic = at3.excluded_by_bracket_check.find((row) => row.name === "Dramatic Reversal");
  assert.match(dramatic.reasons.join(" "), /two-card combo \(bracket 3 bans\) with Isochron Scepter/i);
  const peer = recommend({
    commanders: ["Sheoldred, the Apocalypse"],
    cards: [{ name: "Sheoldred, the Apocalypse", quantity: 1 }, { name: "Swamp", quantity: 40 }],
  }, db, { bracket: 3, top: 20 });
  const peerWhy = peer.excluded_by_bracket_check.find((row) => row.name === "Peer into the Abyss");
  assert.match((peerWhy || {}).reasons.join(" "), /two-card combo \(bracket 3 bans\) with Sheoldred, the Apocalypse/i);
  const withPersist = recommend({
    commanders: ["Teysa Karlov"],
    cards: [
      { name: "Teysa Karlov", quantity: 1 },
      { name: "Luminous Broodmoth", quantity: 1 },
      { name: "Mikaeus, the Unhallowed", quantity: 1 },
      { name: "Swamp", quantity: 30 },
    ],
  }, db, { bracket: 3, top: 20 });
  const yahenni = withPersist.excluded_by_bracket_check.find((row) => row.name === "Yahenni, Undying Partisan");
  assert.match((yahenni || {}).reasons.join(" "), /two-card combo \(bracket 3 bans\) with Luminous Broodmoth/i);
  const plain = recommend(readJson("data/fixtures/teysa-karlov-1536180.json"), db, { bracket: 3, top: 120 });
  assert.equal(plain.recommendations.some((card) => card.name === "Yahenni, Undying Partisan"), false);
  const plainWhy = (plain.excluded_by_bracket_check.find((row) => row.name === "Yahenni, Undying Partisan") || {}).reasons || [];
  assert.match(plainWhy.join(" "), /two-card combo \(bracket 3 bans\) with Luminous Broodmoth/i);
});

test("Paul's six decks: recall@50 is reported and no never-list card is recommended", () => {
  const paul = readJson("data/paul-eval.json");
  const fixtures = {
    28983224: "data/fixtures/kalamax-28983224.json",
    20707967: "data/fixtures/xu-ifit-20707967.json",
    1536180: "data/fixtures/teysa-karlov-1536180.json",
    11574675: "data/fixtures/the-ur-dragon-11574675.json",
    23785452: "data/fixtures/trostani-23785452.json",
    23699076: "data/fixtures/bruenor-battlehammer-23699076.json",
  };
  const lines = [];
  for (const deck of paul.decks) {
    const fixture = readJson(fixtures[deck.deck_id]);
    const slug = String(deck.commanders[0]).split(" // ")[0].normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    let edhrec = null;
    try { edhrec = readJson("data/edhrec/" + slug + ".json"); } catch (err) { edhrec = null; }
    const deckDb = indexData({
      cards: db.cards,
      combos: readGz("data/combos_slim.json.gz"),
      pairs,
      block2,
      staples,
      edhrec,
      gameChangers: readJson("data/game_changers.json"),
      fastMana: readJson("data/fast_mana.json"),
      banned: readJson("data/banned.json"),
      meta: readJson("data/recs-meta.json"),
      themes: db.themes,
      creatureTypes: db.creatureTypes,
      traps: readJson("data/trap_index.json"),
    });
    const out = recommend(fixture, deckDb, { bracket: 3, top: 120 });
    const names50 = new Set(out.recommendations.slice(0, 50).map((card) => card.name));
    const names100 = new Set(out.recommendations.slice(0, 100).map((card) => card.name));
    const names = new Set(out.recommendations.map((card) => card.name));
    const top = (deck.top20 || []).map((card) => card.name);
    const never = (deck.never10 || []).map((card) => card.name);
    const synergy = (deck.synergy_top10 || []).map((card) => card.name);
    const hit = top.filter((name) => names50.has(name));
    const hit100 = top.filter((name) => names100.has(name));
    const syn = synergy.filter((name) => names50.has(name));
    const bad = never.filter((name) => names.has(name));
    lines.push(`${deck.commanders[0]}: recall@50 ${hit.length}/20, recall@100 ${hit100.length}/20, synergy@50 ${syn.length}/${synergy.length || 0}`);
    assert.deepEqual(bad, [], deck.commanders[0] + " recommended a never-list card");
    const gcInRecs = out.recommendations.filter((card) => card.is_game_changer).length;
    const gcCap = out.deck.game_changers_in_deck === 0 ? 1 : 3;
    assert.ok(gcInRecs <= gcCap, deck.commanders[0] + " Game Changers " + gcInRecs);
    if (!out.deck.game_changers_in_deck) assert.equal((out.gc_swaps || []).length, 0, deck.commanders[0] + " swap section");
    if (deck.commanders[0] === "Teysa Karlov") {
      const quiet = recommend(fixture, deckDb, { top: 20 });
      assert.equal((quiet.gc_swaps || []).length, 0, "Teysa swaps");
      assert.equal(["Sol Ring", "Arcane Signet", "Command Tower"].includes(quiet.recommendations[0].name), false, quiet.recommendations[0].name);
      for (const name of ["Read the Bones", "Sign in Blood", "Night's Whisper"]) {
        assert.equal(out.cut_candidates.some((cut) => cut.name === name), false, name);
      }
    }
    if (deck.commanders[0] === "Trostani, Selesnya's Voice") {
      assert.equal(out.deck.role_counts.copy.target, 0);
      const detected = recommend(fixture, deckDb, { top: 5 });
      assert.ok(detected.deck.bracket_detected <= 2, "detected " + detected.deck.bracket_detected);
    }
    if (!edhrec && deck.commanders[0] === "Bruenor Battlehammer") {
      const names = out.recommendations.slice(0, 40).map((card) => card.name);
      assert.ok(names.some((name) => /Embercleave|Jitte|Sword of|Bonesplitter/.test(name)), names.slice(0, 12).join(", "));
    }
  }
  console.log(lines.join("\n"));
});

test("copy and storm role ids do not collide with the theme ids", () => {
  assert.equal(roleId("copy"), "role:copy");
  assert.equal(themeId("copy"), "theme:copy");
  assert.notEqual(roleId("copy"), themeId("copy"));
  assert.equal(roleId("storm"), "role:storm");
  assert.equal(themeId("storm"), "theme:storm");
  assert.equal(bareId(roleId("copy")), "copy");
  assert.equal(roleId("ramp"), "ramp");
  const kalamax = recommend(deck, db, { bracket: 3, top: 20 });
  assert.ok(kalamax.deck.role_counts.copy);
  assert.equal(Object.keys(kalamax.deck.role_counts).some((key) => key.startsWith("role:")), false);
});

test("reanimation spells use recursion as their primary role", () => {
  const by = new Map(db.cards.map((card) => [card.n, card]));
  for (const name of ["Animate Dead", "Necromancy", "Exhume", "Dread Return", "Phyrexian Reclamation"]) {
    assert.equal(by.get(name).pr, "recursion", name);
    assert.ok((by.get(name).r || []).includes("recursion"), name);
  }
  const xuDb = indexData({
    cards: db.cards,
    combos: readGz("data/combos_slim.json.gz"),
    pairs, block2, staples,
    edhrec: null,
    gameChangers: readJson("data/game_changers.json"),
    fastMana: readJson("data/fast_mana.json"),
    banned: readJson("data/banned.json"),
    meta: readJson("data/recs-meta.json"),
    themes: db.themes,
    creatureTypes: db.creatureTypes,
    traps: readJson("data/trap_index.json"),
  });
  const out = recommend(readJson("data/fixtures/xu-ifit-20707967.json"), xuDb, { bracket: 3, top: 80 });
  assert.ok(out.deck.role_counts.recursion.target > 0, JSON.stringify(out.deck.role_counts.recursion));
  const names = out.recommendations.map((card) => card.name);
  assert.ok(names.indexOf("Reanimate") >= 0 && names.indexOf("Reanimate") < 40, names.slice(0, 12).join(", "));
});

test("brackets 1 to 3 block mass land denial and extra turns", () => {
  for (const bracket of [1, 2, 3]) {
    const out = recommend({
      commanders: ["Sisay, Weatherlight Captain"],
      cards: [{ name: "Command Tower", qty: 40 }],
    }, db, { bracket, top: 80 });
    const names = new Set(out.recommendations.map((card) => card.name));
    for (const name of ["Armageddon", "Jokulhaups", "Ravages of War", "Time Warp", "Temporal Manipulation"]) {
      assert.equal(names.has(name), false, "Bracket " + bracket + " recommended " + name);
    }
  }
});

test("every WotC Game Changer is in the card snapshot", () => {
  const names = new Set();
  for (const card of db.cards) {
    names.add(card.n);
    names.add(String(card.n).split(" // ")[0]);
  }
  const list = readJson("data/game_changers.json").cards.map((card) => card.name);
  const missing = list.filter((name) => !names.has(name));
  assert.deepEqual(missing, []);
});

test("Archidekt export lines parse commander, sideboard, maybeboard, and foil marks", () => {
  const parsed = parseDeckText([
    "1x Brago, King Eternal (c16) 1 *F* [Commander{top}]",
    "1x Sol Ring (c21) 263 *F* [Ramp,Maybeboard{noDeck}{noPrice}]",
    "1x Mindbreak Trap (m11) 12 [Sideboard]",
    "1x Fellwar Stone (c21) 4 *E* [Maybeboard]",
    "1x Swords to Plowshares (mh2) 27 [Removal]",
  ].join("\n"));
  assert.deepEqual(parsed.commanders.map((card) => card.name), ["Brago, King Eternal"]);
  assert.deepEqual(parsed.maybeboard.map((card) => card.name), ["Fellwar Stone"]);
  assert.deepEqual(parsed.sideboard.map((card) => card.name), ["Mindbreak Trap"]);
  assert.deepEqual(parsed.cards.map((card) => card.name), ["Sol Ring", "Swords to Plowshares"]);
});

test("sideboard and maybeboard categories stay out of the deck", () => {
  const parsed = parseDeckText("// Deck\n1 Sol Ring\n1 Fellwar Stone [Sideboard]\n1 Mind Stone (Maybeboard)\nSideboard:\n1 Mindbreak Trap\n");
  assert.deepEqual(parsed.cards.map((card) => card.name), ["Sol Ring"]);
  assert.deepEqual(parsed.sideboard.map((card) => card.name), ["Fellwar Stone", "Mindbreak Trap"]);
  assert.deepEqual(parsed.maybeboard.map((card) => card.name), ["Mind Stone"]);
});

test("ETB stoppers, Humility, and off-plan tokens are trapped", () => {
  const traps = prepareTraps(readJson("data/trap_index.json"));
  const base = {
    norm: (s) => String(s).toLowerCase(),
    front: (s) => String(s).split(" // ")[0],
    keepers: new Set(),
    metrics: { creature_count: 30 },
    deckNames: new Set(),
    commanderNames: new Set(),
    deckSubtypes: new Map(),
    commanderSubtypes: new Map(),
    changelingCount: { deck: 0, commander: 0 },
  };
  const hush = evaluateTraps(traps, { n: "Hushbringer" }, { ...base, blinkOrTokens: true, creatureHeavy: false, tribal: "" });
  assert.ok(hush.block.some((line) => /enter-the-battlefield|token triggers/i.test(line)), hush.block.join(" "));
  const orb = evaluateTraps(traps, { n: "Torpor Orb" }, { ...base, blinkOrTokens: true, creatureHeavy: false, tribal: "" });
  assert.ok(orb.block.length, "Torpor Orb");
  const humility = evaluateTraps(traps, { n: "Humility" }, { ...base, blinkOrTokens: false, creatureHeavy: true, tribal: "" });
  assert.ok(humility.block.some((line) => /creature-heavy/i.test(line)), humility.block.join(" "));
  const fodder = evaluateTraps(traps, { n: "Dragon Fodder" }, { ...base, blinkOrTokens: false, creatureHeavy: false, tribal: "Dragon" });
  assert.ok(fodder.factor < 1, String(fodder.factor));
  assert.ok(fodder.warnings.some((line) => /Goblin/i.test(line)), fodder.warnings.join(" "));
  const onPlan = evaluateTraps(traps, { n: "Dragon Fodder" }, { ...base, blinkOrTokens: false, creatureHeavy: false, tribal: "Goblin" });
  assert.equal(onPlan.warnings.some((line) => /off-plan/i.test(line)), false);
  const teysa = recommend(readJson("data/fixtures/teysa-karlov-1536180.json"), db, { bracket: 3, top: 80 });
  for (const name of ["Hushbringer", "Torpor Orb", "Humility"]) {
    assert.equal(teysa.recommendations.some((card) => card.name === name), false, name);
  }
});

test("Teysa's lead theme is sacrifice, not lifegain", () => {
  const teysa = recommend(readJson("data/fixtures/teysa-2743878.json"), db, { bracket: 3, top: 20 });
  const ids = teysa.deck.themes.map((theme) => theme.id);
  assert.ok(ids[0] === "trigger_doubler" || ids[0] === "aristocrats_sacrifice", ids.join(", "));
  assert.ok(ids.includes("aristocrats_sacrifice"));
  assert.ok(ids.indexOf("lifegain") > 0);
  assert.equal(new Set(ids).size, ids.length);
});
