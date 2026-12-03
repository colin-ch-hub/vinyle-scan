// Daily packs: the database hands out a random seed per pack (max 10 a day),
// and every phone derives the same 5 records from that seed and the catalog.
//
// Catalog versions: a pack records the catalog version it was opened with.
// The latest catalog file also carries, for every older version k, each
// card's rarity at that time (field `r<k>`), so packs opened earlier are
// re-drawn exactly as they were, while their cards show today's rarity.

export const PACKS_PER_DAY = 10;
export const CARDS_PER_PACK = 5;
export const CATALOG_VERSION = 2;
export const CATALOG_URL = `data/catalog-v${CATALOG_VERSION}.json`;

export const RARITIES = [
  { id: 0, key: 'common', label: 'Commun', weight: 62, points: 1 },
  { id: 1, key: 'uncommon', label: 'Peu commun', weight: 25, points: 3 },
  { id: 2, key: 'rare', label: 'Rare', weight: 9, points: 10 },
  { id: 3, key: 'epic', label: 'Épique', weight: 3.3, points: 30 },
  { id: 4, key: 'legendary', label: 'Légendaire', weight: 0.7, points: 100 },
  { id: 5, key: 'ultra', label: 'Ultra légendaire', weight: 0.15, points: 300 },
];

/** 32-bit FNV-1a hash of a string. */
export function hashString(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Small deterministic PRNG (mulberry32): same seed, same numbers, on every device. */
export function rng(seed) {
  let a = hashString(String(seed));
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rarity of a card in a given catalog version (undefined: not in that version). */
function rarityIn(card, version, latest) {
  return version === latest ? card.r : card[`r${version}`];
}

/** Group catalog cards by rarity for every version, so draws stay fast. */
export function indexCatalog(catalog) {
  const pools = {};
  for (let v = 1; v <= catalog.version; v++) {
    const byRarity = RARITIES.map(() => []);
    for (const card of catalog.cards) {
      const r = rarityIn(card, v, catalog.version);
      if (r !== undefined) byRarity[r].push(card);
    }
    // Versions published before this file had no extra fields: skip empty ones.
    if (byRarity.some((p) => p.length)) pools[v] = byRarity;
  }
  const byId = new Map(catalog.cards.map((c) => [c.id, c]));
  return { ...catalog, pools, byRarity: pools[catalog.version], byId };
}

function rollRarity(rand, minRarity, byRarity) {
  const pool = RARITIES.filter((r) => r.id >= minRarity && byRarity[r.id].length);
  const total = pool.reduce((s, r) => s + r.weight, 0);
  let x = rand() * total;
  for (const r of pool) {
    x -= r.weight;
    if (x < 0) return r.id;
  }
  return pool[pool.length - 1].id;
}

/**
 * The 5 records of a pack, drawn from the catalog version it was opened with.
 * The last slot is at least "Peu commun". Sorted from most common to rarest
 * (by today's rarity), for a satisfying reveal.
 */
export function drawPack(seed, index, version = index.version) {
  const byRarity = index.pools[version];
  if (!byRarity) return [];
  const rand = rng(seed);
  const cards = [];
  for (let slot = 0; slot < CARDS_PER_PACK; slot++) {
    const rarity = rollRarity(rand, slot === CARDS_PER_PACK - 1 ? 1 : 0, byRarity);
    const pool = byRarity[rarity];
    cards.push(pool[Math.floor(rand() * pool.length)]);
  }
  return cards.sort((a, b) => a.r - b.r);
}

/**
 * A member's virtual collection from their opened packs.
 * @returns Map cardId → { card, count, firstAt }
 */
export function collectionFromPacks(packs, index) {
  const owned = new Map();
  const ordered = packs.slice().sort((a, b) => a.opened_at.localeCompare(b.opened_at));
  for (const pack of ordered) {
    for (const card of drawPack(pack.seed, index, pack.catalog_version)) {
      const entry = owned.get(card.id);
      if (entry) entry.count++;
      else owned.set(card.id, { card, count: 1, firstAt: pack.opened_at });
    }
  }
  return owned;
}

/** Which cards of this pack were new for the member when it was opened. */
export function newCardIds(pack, previousPacks, index) {
  const before = collectionFromPacks(previousPacks.filter((p) => p.id !== pack.id && p.opened_at < pack.opened_at), index);
  return new Set(drawPack(pack.seed, index, pack.catalog_version).map((c) => c.id).filter((id) => !before.has(id)));
}

/** Today's date in Paris, as the database counts it (YYYY-MM-DD). */
export function parisDay(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(now);
}

/** Score for the group ranking: unique records, rarer ones worth more. */
export function collectionScore(owned) {
  let score = 0;
  for (const { card } of owned.values()) score += RARITIES[card.r].points;
  return score;
}
