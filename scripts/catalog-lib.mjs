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

/** How coveted an album is: many people want it compared with how many own it. */
export const covetScore = (c) => c.w / (c.h + 300);

// Share of cards per tier, from the most coveted down (same as catalog v1).
export const TIER_SHARES = [{ r: 4, share: 0.03 }, { r: 3, share: 0.07 }, { r: 2, share: 0.15 }, { r: 1, share: 0.25 }, { r: 0, share: 1 }];

/** Give each card a tier (`r`) by covet-score percentile, in place. */
export function assignTiers(cards) {
  const ranked = cards.slice().sort((a, b) => covetScore(b) - covetScore(a));
  let start = 0;
  for (const tier of TIER_SHARES) {
    const end = tier.share >= 1 ? ranked.length : start + Math.round(ranked.length * tier.share);
    for (let i = start; i < end; i++) ranked[i].r = tier.r;
    start = end;
  }
  return cards;
}
