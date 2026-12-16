import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";

const featured = JSON.parse(readFileSync(new URL("../data/featured-decks.json", import.meta.url), "utf8"));
const html = readFileSync(new URL("../random.html", import.meta.url), "utf8");

test("featured lists are long, labelled, and filtered", () => {
  assert.equal(featured.decks.length, 3);
  const bannedAdds = {
    "29263611": ["Deadeye Navigator", "Felidar Guardian"],
    "28297586": ["Cleric Class"],
    "27761290": ["Najeela, the Blade-Blossom", "Sakashima of a Thousand Faces", "Village Bell-Ringer"],
  };
  for (const deck of featured.decks) {
    assert.ok(deck.recs.length >= 75 && deck.recs.length <= 100, deck.short_name + " " + deck.recs.length);
    assert.equal(deck.judgment, "judgment, not test-proven");
    assert.ok(deck.plan);
    const hand = deck.recs.filter((card) => card.hand_checked);
    const expectedHand = deck.id === "27761290" ? 14 : 15;
    assert.equal(hand.length, expectedHand, deck.short_name);
    assert.ok(hand.every((card) => card.tier === "top"), deck.short_name);
    assert.ok(deck.recs.some((card) => card.extra_confident && card.tier === "top"), deck.short_name);
    assert.ok(deck.recs.some((card) => card.tier === "strong"), deck.short_name);
    assert.ok(deck.recs.some((card) => card.tier === "look"), deck.short_name);
    const names = new Set(deck.recs.map((card) => card.name));
    for (const name of bannedAdds[deck.id]) assert.equal(names.has(name), false, deck.short_name + " " + name);
    if (deck.id === "27761290") {
      for (const name of ["Tataru Taru", "Ruby, Daring Tracker", "Mindbreak Trap", "Dihada, Binder of Wills", "Fellwar Stone"]) {
        assert.equal(names.has(name), false, "sideboard " + name);
      }
    }
    assert.equal(JSON.stringify(deck).includes("Voynich"), false, deck.short_name);
    assert.equal(JSON.stringify(deck).includes("Claude"), false, deck.short_name);
  }
  assert.match(html, /tab: "recs"/);
  assert.match(html, /function tabFromHash\(\)/);
  assert.match(html, /id="tab-recs"[^>]*aria-selected="true"/);
  assert.match(html, /id="draw-pane" hidden/);
  for (const hash of ["#recs", "#draw", "#list", "#saved"]) {
    assert.match(html, new RegExp("name === \"" + hash.slice(1) + "\""));
  }
  assert.match(html, /data-bracket="1"/);
  assert.match(html, /data-bracket="5"/);
  assert.match(html, /recs-tier-top\{background:#9a3412/);
  assert.match(html, /recs-tier-strong\{background:#b45309/);
  assert.match(html, /recs-tier-look\{background:#7c2d12/);
});
