// Data for one friends' group: its members and their records.
// Two interchangeable backends with the same async API:
//   SupabaseStore: shared online database (the real thing)
//   LocalStore:    localStorage on this device (local mode, tests)

export const LISTS = { collection: 'collection', wishlist: 'wishlist' };

export function normalizeGroupCode(raw) {
  return String(raw ?? '').trim().toLowerCase().replace(/\s+/g, '-');
}

export function normalizeName(raw) {
  return String(raw ?? '').trim().replace(/\s+/g, ' ').slice(0, 30);
}

const ITEM_FIELDS = ['source', 'source_id', 'album_key', 'title_key', 'barcode', 'title', 'artist',
  'year', 'country', 'label', 'catno', 'format', 'cover_url', 'url'];

/** Turn a lookup result into the row shape stored in the database. */
export function recordToRow(record) {
  const row = {
    source: record.source, source_id: record.sourceId, album_key: record.albumKey,
    title_key: record.titleKey, barcode: record.barcode, title: record.title, artist: record.artist,
    year: record.year, country: record.country, label: record.label, catno: record.catno,
    format: record.format, cover_url: record.coverUrl, url: record.url,
  };
  for (const f of ITEM_FIELDS) row[f] = String(row[f] ?? '').slice(0, 500);
  return row;
}

const uuid = () => globalThis.crypto?.randomUUID?.()
  ?? 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });

export class LocalStore {
  constructor(groupCode, storage = globalThis.localStorage) {
    this.groupCode = groupCode;
    this.storage = storage;
    this.key = `vinyle-scan.local.${groupCode}`;
  }

  get isShared() { return false; }

  #read() {
    try {
      const d = JSON.parse(this.storage.getItem(this.key) ?? 'null');
      if (d && Array.isArray(d.members) && Array.isArray(d.items)) return { packs: [], trades: [], ...d };
    } catch { /* fall through */ }
    return { members: [], items: [], packs: [], trades: [] };
  }

  #write(d) { this.storage.setItem(this.key, JSON.stringify(d)); }

  async listMembers() {
    return this.#read().members.slice().sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }

  async addMember(name) {
    const d = this.#read();
    const existing = d.members.find((m) => m.name.toLowerCase() === name.toLowerCase());
    if (existing) return existing;
    const member = { id: uuid(), group_code: this.groupCode, name, created_at: new Date().toISOString() };
    d.members.push(member);
    this.#write(d);
    return member;
  }

  async listItems() {
    return this.#read().items.slice().sort((a, b) => b.added_at.localeCompare(a.added_at));
  }

  async addItem(memberId, list, record) {
    const d = this.#read();
    const item = { id: uuid(), group_code: this.groupCode, member_id: memberId, list,
      ...recordToRow(record), added_at: new Date().toISOString() };
    d.items.push(item);
    this.#write(d);
    return item;
  }

  async removeItem(id) {
    const d = this.#read();
    d.items = d.items.filter((i) => i.id !== id);
    this.#write(d);
  }

  async listPacks() {
    return this.#read().packs.slice().sort((a, b) => a.opened_at.localeCompare(b.opened_at));
  }

  async openPack(memberId, catalogVersion, { day, limit }) {
    const d = this.#read();
    if (d.packs.filter((p) => p.member_id === memberId && p.day === day).length >= limit) {
      throw new Error('Plus de packs aujourd\'hui, reviens demain !');
    }
    const pack = { id: uuid(), group_code: this.groupCode, member_id: memberId, day,
      seed: uuid().replace(/-/g, ''), catalog_version: catalogVersion, opened_at: new Date().toISOString() };
    d.packs.push(pack);
    this.#write(d);
    return pack;
  }

  async listTrades() {
    return this.#read().trades.slice().sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  async proposeTrade(fromMember, toMember, giveCard, wantCard) {
    const d = this.#read();
    const trade = { id: uuid(), group_code: this.groupCode, from_member: fromMember, to_member: toMember,
      give_card: giveCard, want_card: wantCard, status: 'pending', created_at: new Date().toISOString(), decided_at: null };
    d.trades.push(trade);
    this.#write(d);
    return trade;
  }

  async respondTrade(tradeId, memberId, action) {
    const d = this.#read();
    const t = d.trades.find((x) => x.id === tradeId);
    if (!t) throw new Error('Échange introuvable');
    if (t.status !== 'pending') throw new Error('Cet échange est déjà terminé');
    if (action === 'cancel' ? memberId !== t.from_member : memberId !== t.to_member) throw new Error('Pas ton échange');
    t.status = { accept: 'accepted', decline: 'declined', cancel: 'cancelled' }[action];
    t.decided_at = new Date().toISOString();
    this.#write(d);
    return t;
  }

  async moveToCollection(id) {
    const d = this.#read();
    const item = d.items.find((i) => i.id === id);
    if (item) Object.assign(item, { list: LISTS.collection, added_at: new Date().toISOString() });
    this.#write(d);
    return item;
  }
}

export class SupabaseStore {
  constructor(groupCode, { url, anonKey, fetchImpl = (...a) => fetch(...a) }) {
    this.groupCode = groupCode;
    this.base = `${url.replace(/\/$/, '')}/rest/v1`;
    this.fetch = fetchImpl;
    // The group code travels in a header; the database's row-level security
    // only returns rows whose group_code matches it.
    this.headers = {
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
      'x-group-code': groupCode,
      'Content-Type': 'application/json',
    };
  }

  get isShared() { return true; }

  async #req(path, { method = 'GET', body, headers = {} } = {}) {
    let res;
    try {
      res = await this.fetch(`${this.base}/${path}`, {
        method,
        headers: { ...this.headers, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new Error('Pas de connexion à la base. Vérifie ton réseau.');
    }
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json()).message ?? ''; } catch { /* ignore */ }
      throw new Error(`Erreur de la base (${res.status}) ${detail}`.trim());
    }
    return res.status === 204 ? null : res.json();
  }

  /** PostgREST caps responses at 1000 rows: page through with Range. */
  async #all(path) {
    const rows = [];
    for (let from = 0; ; from += 1000) {
      const page = await this.#req(path, { headers: { Range: `${from}-${from + 999}`, 'Range-Unit': 'items' } });
      rows.push(...page);
      if (page.length < 1000) return rows;
    }
  }

  listMembers() {
    return this.#all('members?select=*&order=name.asc');
  }

  async addMember(name) {
    const existing = (await this.listMembers()).find((m) => m.name.toLowerCase() === name.toLowerCase());
    if (existing) return existing;
    const [member] = await this.#req('members', {
      method: 'POST', body: { group_code: this.groupCode, name }, headers: { Prefer: 'return=representation' },
    });
    return member;
  }

  listItems() {
    return this.#all('items?select=*&order=added_at.desc');
  }

  async addItem(memberId, list, record) {
    const [item] = await this.#req('items', {
      method: 'POST',
      body: { group_code: this.groupCode, member_id: memberId, list, ...recordToRow(record) },
      headers: { Prefer: 'return=representation' },
    });
    return item;
  }

  async removeItem(id) {
    await this.#req(`items?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  listPacks() {
    return this.#all('packs?select=*&order=opened_at.asc');
  }

  /** The database draws the pack and enforces the daily limit. */
  async openPack(memberId, catalogVersion) {
    try {
      return await this.#req('rpc/open_pack', {
        method: 'POST', body: { p_member: memberId, p_catalog_version: catalogVersion },
      });
    } catch (err) {
      const m = /Plus de packs[^"]*|Membre inconnu[^"]*/.exec(err.message);
      if (m) throw new Error(m[0]);
      if (/\b404\b|PGRST202|open_pack/.test(err.message)) {
        throw new Error('Les packs ne sont pas encore activés dans la base (supabase/packs.sql).');
      }
      throw err;
    }
  }

  async listTrades() {
    try {
      return await this.#all('trades?select=*&order=created_at.asc');
    } catch (err) {
      if (/\b404\b|PGRST205|trades/.test(err.message)) return null; // not enabled yet
      throw err;
    }
  }

  async proposeTrade(fromMember, toMember, giveCard, wantCard) {
    try {
      const [trade] = await this.#req('trades', {
        method: 'POST',
        body: { group_code: this.groupCode, from_member: fromMember, to_member: toMember, give_card: giveCard, want_card: wantCard },
        headers: { Prefer: 'return=representation' },
      });
      return trade;
    } catch (err) {
      if (/\b404\b|PGRST205/.test(err.message)) throw new Error('Les échanges ne sont pas encore activés dans la base (supabase/trades.sql).');
      throw err;
    }
  }

  async respondTrade(tradeId, memberId, action) {
    try {
      return await this.#req('rpc/respond_trade', { method: 'POST', body: { p_trade: tradeId, p_member: memberId, p_action: action } });
    } catch (err) {
      const m = /Échange introuvable|Cet échange est déjà terminé|Seul [^"]*/.exec(err.message);
      if (m) throw new Error(m[0]);
      throw err;
    }
  }

  async moveToCollection(id) {
    const [item] = await this.#req(`items?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { list: LISTS.collection, added_at: new Date().toISOString() },
      headers: { Prefer: 'return=representation' },
    });
    return item;
  }
}

export function openStore(groupCode, config) {
  return config.url && config.anonKey
    ? new SupabaseStore(groupCode, config)
    : new LocalStore(groupCode);
}

/**
 * Who in the group already has this album, or wants it.
 * A match is the same pressing (barcode / source id), the same album
 * (Discogs master or MusicBrainz release group), or the same artist + title.
 * @param records lookup results for the scanned disc (all its editions)
 * @param items   every item of the group
 * @returns {{ owners: Array<{memberId, item, sameEdition}>, wishers: Array<{memberId, item}> }}
 */
export function findInGroup(records, items, { barcode = '' } = {}) {
  const barcodes = new Set([barcode, ...records.map((r) => r.barcode)].filter((b) => b && b.length >= 8));
  const sourceIds = new Set(records.map((r) => `${r.source}:${r.sourceId}`));
  const albumKeys = new Set(records.map((r) => r.albumKey).filter(Boolean));
  const titleKeys = new Set(records.map((r) => r.titleKey).filter(Boolean));

  const owners = new Map();
  const wishers = new Map();
  for (const item of items) {
    const sameEdition = barcodes.has(item.barcode) || sourceIds.has(`${item.source}:${item.source_id}`);
    const sameAlbum = sameEdition || albumKeys.has(item.album_key) || titleKeys.has(item.title_key);
    if (!sameAlbum) continue;
    const bucket = item.list === LISTS.collection ? owners : wishers;
    const prev = bucket.get(item.member_id);
    if (!prev || (sameEdition && !prev.sameEdition)) bucket.set(item.member_id, { memberId: item.member_id, item, sameEdition });
  }
  return { owners: [...owners.values()], wishers: [...wishers.values()] };
}
