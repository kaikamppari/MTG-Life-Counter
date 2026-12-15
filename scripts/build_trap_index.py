#!/usr/bin/env python3
"""Build data/trap_index.json from Dave's trap rules and the Scryfall oracle cache.

Applies the uploaded fixes: TRAP_05 needs 15 instants or a spells commander,
modal wipes warn instead of penalizing, lifelink sources skip TRAP_17, and
'non-Subtype' is not a tribal lord. fast_mana_block is left out.
"""
import gzip
import json
import re
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ORACLE = Path("/tmp/recs-src/oracle-cards.jsonl.gz")
RULES = Path("/tmp/trap_rules.json")
OUT = ROOT / "data" / "trap_index.json"

MODAL_RULES = {
    "TRAP_08_WRATH_GO_WIDE",
    "TRAP_15_MASS_ARTIFACT_DESTRUCTION",
    "TRAP_16_MASS_ENCHANTMENT_DESTRUCTION",
}
LIFELINK_GRANT = re.compile(r"gains?\s+lifelink", re.I)
MODAL = re.compile(r"choose (?:one or more|one|two)\b", re.I)
ETB_STOP = re.compile(r"don't cause abilities to trigger|doesn't cause abilities to trigger", re.I)
HUMILITY = re.compile(r"all creatures lose all abilities", re.I)
TOKEN_TYPE = re.compile(r"\b([A-Za-z][A-Za-z'-]+)\s+creature tokens?\b")
COPY_TOKEN = re.compile(r"token that'?s a copy|tokens? that are copies|copy of (?:target|that|another)", re.I)
CREATURE_TOKEN = re.compile(r"creature tokens?", re.I)
NOT_TRIBE = {"token", "creature", "tapped", "untapped", "artifact", "legendary"}


def norm(name):
    text = unicodedata.normalize("NFKD", name or "")
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    return text.lower().replace("\u2019", "'").split(" // ")[0].strip()


def flags_of(text):
    value = 0
    if "i" in (text or ""):
        value |= re.I
    if "m" in (text or ""):
        value |= re.M
    return value


def rx(spec):
    if not spec:
        return None
    return re.compile(spec.get("regex") or "", flags_of(spec.get("flags")))


def oracle_text(card):
    if card.get("oracle_text"):
        return card["oracle_text"]
    faces = card.get("card_faces") or []
    return "\n//\n".join(face.get("oracle_text") or "" for face in faces)


def type_line(card):
    if card.get("type_line"):
        return card["type_line"]
    faces = card.get("card_faces") or []
    return " // ".join(face.get("type_line") or "" for face in faces)


def front_type(tl):
    return (tl or "").split(" // ")[0]


def subtypes(tl):
    parts = front_type(tl).split("—")
    if len(parts) < 2:
        return []
    return [part.strip() for part in parts[1].split() if part.strip()]


def forms(sub):
    out = [sub]
    low = sub.lower()
    if low == "elf":
        out.append("Elves")
    if low.endswith("fe"):
        out.append(sub[:-2] + "ves")
    elif low.endswith("f"):
        out.append(sub[:-1] + "ves")
    out.append(sub + "s")
    out.append(sub + "es")
    seen = []
    for item in out:
        if item not in seen:
            seen.append(item)
    return seen


def fix_rules(rules):
    for rule in rules:
        if rule["id"] != "TRAP_05_ONE_SPELL_PER_TURN":
            continue
        for clause in rule["deck_condition"].get("any") or []:
            if clause.get("type") == "metric" and clause.get("metric") == "instant_sorcery_count":
                clause["value"] = 15
            if clause.get("type") == "count":
                clause["regex"] = "Whenever you cast (an? )?(instant|sorcery|noncreature)|Magecraft"
    return rules


def set_key(clause):
    where = clause.get("where_type_line") or {}
    return json.dumps([
        clause.get("field"),
        clause.get("regex"),
        clause.get("flags") or "",
        where.get("regex") or "",
        where.get("flags") or "",
    ], separators=(",", ":"))


def simplify(condition, sets):
    if not condition:
        return None
    out = {}
    for key in ("all", "any"):
        clauses = []
        for clause in condition.get(key) or []:
            if clause.get("type") == "metric":
                clauses.append({"kind": "metric", "metric": clause["metric"], "op": clause["op"], "value": clause["value"]})
            elif clause.get("type") == "count":
                sid = sets[set_key(clause)]
                clauses.append({"kind": "count", "scope": clause.get("scope") or "deck", "set": sid, "op": clause["op"], "value": clause["value"]})
            elif clause.get("type") == "count_template":
                clauses.append({"kind": "template", "scope": clause.get("scope") or "deck", "op": clause["op"], "value": clause["value"]})
        if clauses:
            out[key] = clauses
    return out


def main():
    raw = json.loads(RULES.read_text())
    rules = fix_rules(raw["rules"])
    set_ids = {}
    compiled_sets = []

    def intern_set(clause):
        key = set_key(clause)
        if key not in set_ids:
            set_ids[key] = "s%d" % len(compiled_sets)
            where = clause.get("where_type_line") or {}
            compiled_sets.append({
                "id": set_ids[key],
                "field": clause.get("field"),
                "rx": re.compile(clause.get("regex") or "", flags_of(clause.get("flags"))),
                "where": re.compile(where["regex"], flags_of(where.get("flags"))) if where.get("regex") else None,
                "names": [],
            })
        return set_ids[key]

    for rule in rules:
        cond = rule.get("deck_condition") or {}
        for clause in (cond.get("all") or []) + (cond.get("any") or []):
            if clause.get("type") == "count":
                intern_set(clause)

    compiled_rules = []
    for rule in rules:
        match = rule.get("card_match") or {}
        compiled_rules.append({
            "id": rule["id"],
            "action": (rule.get("action") or {}).get("type") or "penalty",
            "weight": (rule.get("action") or {}).get("weight") or 0,
            "reason": rule.get("reason") or rule["id"],
            "when": simplify(rule.get("deck_condition"), set_ids),
            "kind": match.get("kind") or "",
            "oracle": rx(match.get("oracle_text")),
            "not_oracle": rx(match.get("not_oracle_text")),
            "type_rx": rx(match.get("type_line")),
            "not_type": rx(match.get("not_type_line")),
            "template": (match.get("oracle_text_template") or {}).get("regex_template"),
            "template_flags": (match.get("oracle_text_template") or {}).get("flags") or "",
        })

    hits = {}
    modal = {}
    lords = {}
    changelings = []
    etb_stoppers = []
    humility = []
    token_types = {}

    def add(table, name, rule_id):
        key = norm(name)
        table.setdefault(key, [])
        if rule_id not in table[key]:
            table[key].append(rule_id)

    with gzip.open(ORACLE, "rt") as handle:
        for line in handle:
            card = json.loads(line)
            if (card.get("legalities") or {}).get("commander") == "not_legal":
                continue
            name = card.get("name")
            if not name:
                continue
            text = oracle_text(card)
            tl = type_line(card)
            front = front_type(tl)
            for spec in compiled_sets:
                field = text if spec["field"] == "oracle_text" else tl
                if spec["where"] and not spec["where"].search(front):
                    continue
                if spec["rx"].search(field or ""):
                    spec["names"].append(norm(name))
            if "Changeling" in (card.get("keywords") or []) or re.search(r"\bchangeling\b", text or "", re.I):
                changelings.append(norm(name))
            if ETB_STOP.search(text or ""):
                etb_stoppers.append(norm(name))
            if HUMILITY.search(text or "") and not MODAL.search(text or ""):
                humility.append(norm(name))
            if CREATURE_TOKEN.search(text or "") and not COPY_TOKEN.search(text or ""):
                types = []
                for match in TOKEN_TYPE.finditer(text or ""):
                    word = match.group(1)
                    if word.lower() in NOT_TRIBE:
                        continue
                    if word not in types:
                        types.append(word)
                if not types:
                    types = ["*"]
                token_types[norm(name)] = types
            for rule in compiled_rules:
                if rule["kind"] == "self_subtype_lord":
                    if "Creature" not in front:
                        continue
                    matched = []
                    for sub in subtypes(tl):
                        if sub in ("Legendary",):
                            continue
                        alt = "|".join(re.escape(form) for form in forms(sub))
                        pattern = rule["template"].replace("{SUBTYPE}", "(?:%s)" % alt)
                        cre = re.compile(pattern, flags_of(rule["template_flags"]))
                        ok = False
                        for match in cre.finditer(text or ""):
                            start = match.start()
                            prev = (text or "")[max(0, start - 4):start].lower()
                            if prev == "non-":
                                continue
                            ok = True
                            break
                        if ok:
                            matched.append(sub)
                            break
                    if matched:
                        lords[norm(name)] = matched
                    continue
                if rule["oracle"] and not rule["oracle"].search(text or ""):
                    continue
                if rule["not_oracle"] and rule["not_oracle"].search(text or ""):
                    continue
                if rule["type_rx"] and not rule["type_rx"].search(front):
                    continue
                if rule["not_type"] and rule["not_type"].search(front):
                    continue
                if not rule["oracle"] and not rule["type_rx"]:
                    continue
                if rule["id"] == "TRAP_17_LIFEGAIN_PAYOFF_NO_SOURCES" and LIFELINK_GRANT.search(text or ""):
                    continue
                if rule["id"] in MODAL_RULES and MODAL.search(text or ""):
                    add(modal, name, rule["id"])
                    continue
                add(hits, name, rule["id"])

    payload = {
        "version": 1,
        "fixes": [
            "keepers and Kalamax keepers are skipped at score time",
            "traps demote or block recommendations only",
            "TRAP_05 requires 15 instants or sorceries, or a spells commander",
            "TRAP_12 rejects a subtype preceded by non-",
            "TRAP_08/15/16 warn only on Choose one or more",
            "TRAP_17 exempts cards that grant lifelink",
            "fast_mana_block is not applied",
        ],
        "rules": [{
            "id": rule["id"],
            "action": rule["action"],
            "weight": rule["weight"],
            "reason": rule["reason"],
            "when": rule["when"],
            "kind": rule["kind"],
        } for rule in compiled_rules],
        "hits": hits,
        "modal": modal,
        "lords": lords,
        "changelings": changelings,
        "sets": {spec["id"]: spec["names"] for spec in compiled_sets},
        "etb_stoppers": etb_stoppers,
        "humility": humility,
        "token_types": token_types,
    }
    OUT.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False))
    print("rules", len(payload["rules"]), "hits", len(hits), "modal", len(modal), "lords", len(lords), "bytes", OUT.stat().st_size)


if __name__ == "__main__":
    main()
