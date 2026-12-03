// Market price and genres of a real record, from Discogs.
// One call to /releases/{id} gives the lowest price on the marketplace, how
// many copies are for sale, the genres and the community have / want counts.
// Records found on MusicBrainz are matched to a Discogs release by barcode
// (needs a Discogs token). Results are cached on the phone for a week, and
// calls are spaced out to respect Discogs' rate limit.

const API = 'https://api.discogs.com';
const CACHE_KEY = 'vinyle-scan.market';
const TTL = 7 * 24 * 3600 * 1000;
const MISS_TTL = 2 * 24 * 3600 * 1000;

export const itemKey = (item) => `${item.source}:${item.source_id}`;

/** Discogs release id of a stored item, when it came from Discogs. */
export function discogsReleaseId(item) {
  return item.source === 'Discogs' && /^\d+$/.test(item.source_id ?? '') ? item.source_id : '';
}

/** The useful part of a Discogs release. */
export function parseRelease(data) {
  return {
    releaseId: String(data.id),
    price: typeof data.lowest_price === 'number' ? data.lowest_price : null,
    forSale: data.num_for_sale ?? 0,
    genres: data.genres ?? [],
    styles: data.styles ?? [],
    have: data.community?.have ?? 0,
    want: data.community?.want ?? 0,
  };
}

export class Market {
  constructor({ getToken = () => '', fetchImpl = (...a) => fetch(...a), storage = globalThis.localStorage, onUpdate = () => {} } = {}) {
    this.getToken = getToken;
    this.fetch = fetchImpl;
    this.storage = storage;
    this.onUpdate = onUpdate;
    this.pending = new Map(); // key → promise
    this.queue = Promise.resolve();
    try { this.cache = JSON.parse(storage?.getItem(CACHE_KEY) ?? '{}') ?? {}; } catch { this.cache = {}; }
  }

  #save() {
    try { this.storage?.setItem(CACHE_KEY, JSON.stringify(this.cache)); } catch { /* full: ignore */ }
  }

  /** Cached info (or null for "not on Discogs"), undefined when unknown yet. */
  cached(item) {
    const hit = this.cache[itemKey(item)];
    if (!hit) return undefined;
    if (Date.now() - hit.at > (hit.info ? TTL : MISS_TTL)) return undefined;
    return hit.info;
  }

  /** Can this item get a price at all with the current settings? */
  canLookUp(item) {
    return Boolean(discogsReleaseId(item) || (this.getToken() && (item.barcode ?? '').length >= 8));
  }

  async #get(path) {
    const token = this.getToken();
    // Space calls out: 60/min with a token, 25/min without.
    const turn = this.queue.then(() => new Promise((r) => setTimeout(r, token ? 1100 : 2500)));
    this.queue = turn;
    await turn;
    const res = await this.fetch(`${API}${path}`, {
      headers: { Accept: 'application/json', ...(token ? { Authorization: `Discogs token=${token}` } : {}) },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Discogs ${res.status}`);
    return res.json();
  }

  /** Fetch (once) and cache the market info of an item. */
  lookUp(item) {
    const key = itemKey(item);
    if (this.cached(item) !== undefined) return Promise.resolve(this.cached(item));
    if (this.pending.has(key)) return this.pending.get(key);
    const p = (async () => {
      let id = discogsReleaseId(item);
      if (!id && this.getToken() && item.barcode) {
        const found = await this.#get(`/database/search?${new URLSearchParams({ barcode: item.barcode, type: 'release', per_page: '10' })}`);
        const hits = found?.results ?? [];
        id = String((hits.find((r) => (r.format ?? []).some((f) => /vinyl|lp/i.test(f))) ?? hits[0])?.id ?? '');
      }
      const data = id ? await this.#get(`/releases/${id}?curr_abbr=EUR`) : null;
      const info = data ? parseRelease(data) : null;
      this.cache[key] = { at: Date.now(), info };
      this.#save();
      return info;
    })().catch(() => undefined).finally(() => {
      this.pending.delete(key);
      this.onUpdate(item);
    });
    this.pending.set(key, p);
    return p;
  }
}

export const euros = (n) => `${n.toLocaleString('fr', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })} €`;

/** Statistics of a member's real collection. */
export function collectionStats(items, infoOf) {
  const count = (keyFn) => {
    const m = new Map();
    for (const i of items) for (const k of [keyFn(i)].flat().filter(Boolean)) m.set(k, (m.get(k) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fr'));
  };
  const decade = (i) => (/^\d{4}/.test(i.year ?? '') ? `${i.year.slice(0, 3)}0s` : '');
  const priced = items.map((i) => ({ item: i, info: infoOf(i) })).filter((x) => x.info?.price != null);
  return {
    total: items.length,
    value: priced.reduce((s, x) => s + x.info.price, 0),
    priced: priced.length,
    top: priced.sort((a, b) => b.info.price - a.info.price).slice(0, 3),
    decades: count(decade).sort((a, b) => a[0].localeCompare(b[0])),
    genres: count((i) => infoOf(i)?.genres ?? []),
    artists: count((i) => i.artist).slice(0, 5),
    labels: count((i) => (i.label ?? '').split(',')[0].trim()).slice(0, 5),
    coveted: items.map((i) => ({ item: i, info: infoOf(i) })).filter((x) => x.info?.want)
      .sort((a, b) => b.info.want / (b.info.have + 50) - a.info.want / (a.info.have + 50))[0] ?? null,
  };
}
