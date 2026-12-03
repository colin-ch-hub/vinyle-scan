// Pure helpers for catalog upgrades (tested in tests/catalog-lib.test.js).

/**
 * Next catalog version from the previous one, without changing how packs
 * opened with older versions are drawn: every existing card keeps its old
 * rarity in `r<old version>` and its position in the list; new cards are
 * appended at the end (they are absent from older versions).
 */
export function upgradeCatalog(prev, { extraCards = [], rarityOverride = () => undefined } = {}) {
  const version = prev.version + 1;
  const known = new Set(prev.cards.map((c) => c.id));
  const cards = prev.cards.map((c) => {
    const next = { ...c, [`r${prev.version}`]: c.r };
    const override = rarityOverride(c);
    if (override !== undefined) next.r = override;
    return next;
  });
  for (const extra of extraCards) {
    if (known.has(extra.id)) continue;
    known.add(extra.id);
    const override = rarityOverride(extra);
    cards.push({ ...extra, r: override ?? extra.r ?? 0 });
  }
  return { ...prev, version, generatedAt: new Date().toISOString(), cards };
}

export const isOasis = (card) => /^oasis$/i.test(String(card.a ?? '').trim());
