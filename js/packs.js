// Daily packs: the database hands out a random seed per pack (max 10 a day),
// and every phone derives the same 5 records from that seed and the catalog.
//
// Catalog versions: a pack records the catalog version it was opened with.
// The latest catalog file also carries, for every older version k, each
// card's rarity at that time (field `r<k>`), so packs opened earlier are
// re-drawn exactly as they were, while their cards show today's rarity.

import { titleKey } from './lookup.js';

export const PACKS_PER_DAY = 10;
export const CARDS_PER_PACK = 5;
export const CATALOG_VERSION = 3;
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

// ---------- trades ----------
// A trade is a row (from_member gives give_card, to_member gives want_card).
// Collections are replayed in time order: packs add cards, accepted trades
// move them. A trade that one side could not honour at the moment it was
// accepted is simply ignored, so nobody can forge cards with a fake trade.

/**
 * Every member's collection from the group's packs and trades.
 * @returns {{ byMember: Map<memberId, Map<cardId, {card, count, firstAt}>>, applied: Set<tradeId> }}
 */
export function groupCollections(packs, trades, index) {
  const events = [
    ...packs.map((p) => ({ at: p.opened_at, kind: 0, p })),
    ...trades.filter((t) => t.status === 'accepted' && t.decided_at).map((t) => ({ at: t.decided_at, kind: 1, t })),
  ].sort((a, b) => a.at.localeCompare(b.at) || a.kind - b.kind);
  const byMember = new Map();
  const of = (id) => {
    if (!byMember.has(id)) byMember.set(id, new Map());
    return byMember.get(id);
  };
  const add = (owned, card, at) => {
    const e = owned.get(card.id);
    if (e) e.count++;
    else owned.set(card.id, { card, count: 1, firstAt: at });
  };
  const take = (owned, id) => {
    const e = owned.get(id);
    if (--e.count === 0) owned.delete(id);
    return e.card;
  };
  const applied = new Set();
  for (const ev of events) {
    if (ev.kind === 0) {
      const owned = of(ev.p.member_id);
      for (const card of drawPack(ev.p.seed, index, ev.p.catalog_version)) add(owned, card, ev.p.opened_at);
      continue;
    }
    const t = ev.t;
    const a = of(t.from_member);
    const b = of(t.to_member);
    if (t.from_member === t.to_member || t.give_card === t.want_card) continue;
    if (!a.has(t.give_card) || !b.has(t.want_card)) continue;
    add(b, take(a, t.give_card), t.decided_at);
    add(a, take(b, t.want_card), t.decided_at);
    applied.add(t.id);
  }
  return { byMember, applied };
}

/** Can this pending trade still happen with today's collections? */
export function tradePossible(trade, byMember) {
  return Boolean(byMember.get(trade.from_member)?.has(trade.give_card) && byMember.get(trade.to_member)?.has(trade.want_card));
}

// ---------- holo cards ----------
// A card turns holographic when its owner also has the real record in their
// scanned collection (same Discogs master, or same artist + title).

/** Keys of the real records of one member: 'm<master id>' and title keys. */
export function realRecordKeys(items) {
  const keys = new Set();
  for (const i of items) {
    const m = /^dgm:(\d+)$/.exec(i.album_key ?? '');
    if (m) keys.add(`m${m[1]}`);
    if (i.title_key) keys.add(i.title_key);
  }
  return keys;
}

export function isHolo(card, keys) {
  return keys.has(card.id) || keys.has(titleKey(card.a, card.t));
}

/** Holo cards are worth twice their points. */
export function scoreWithHolo(owned, keys) {
  let score = 0;
  for (const { card } of owned.values()) score += RARITIES[card.r].points * (keys && isHolo(card, keys) ? 2 : 1);
  return score;
}
