export function slugify(name) {
  return String(name || "").split(" // ")[0]
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

// Partner decks are stored under the two slugs sorted and joined. Try that
// before either commander's own page, so a partner who also has a solo page
// does not hide the pair.
export function edhrecCandidates(commanders) {
  const solos = (commanders || []).map(slugify).filter(Boolean);
  const out = [];
  if (solos.length >= 2) out.push([...solos].sort().join("-"));
  for (const slug of solos) {
    if (!out.includes(slug)) out.push(slug);
  }
  return out;
}
