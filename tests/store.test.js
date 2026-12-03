import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalStore, SupabaseStore, findInGroup, normalizeGroupCode, recordToRow, LISTS } from '../js/store.js';

class MemoryStorage {
  #data = new Map();
  getItem(k) { return this.#data.has(k) ? this.#data.get(k) : null; }
  setItem(k, v) { this.#data.set(k, String(v)); }
}

const record = (extra = {}) => ({
  source: 'Discogs', sourceId: '1', albumKey: 'dgm:10', titleKey: 'beatles|abbey road',
  barcode: '602508007159', title: 'Abbey Road', artist: 'The Beatles', year: '2019', ...extra,
});

test('normalizeGroupCode', () => {
  assert.equal(normalizeGroupCode('  Les Disquaires  du Jeudi '), 'les-disquaires-du-jeudi');
});

test('LocalStore: members, items, move, remove, isolation between groups', async () => {
  const storage = new MemoryStorage();
  const s = new LocalStore('potes', storage);
  const colin = await s.addMember('Colin');
  assert.equal((await s.addMember('colin')).id, colin.id, 'same name = same member');
  const max = await s.addMember('Max');
  assert.deepEqual((await s.listMembers()).map((m) => m.name), ['Colin', 'Max']);

  const wish = await s.addItem(colin.id, LISTS.wishlist, record());
  await s.addItem(max.id, LISTS.collection, record({ sourceId: '2' }));
  assert.equal(wish.title_key, 'beatles|abbey road');
  await s.moveToCollection(wish.id);
  assert.equal((await s.listItems()).find((i) => i.id === wish.id).list, LISTS.collection);
  await s.removeItem(wish.id);
  assert.equal((await s.listItems()).length, 1);

  assert.equal((await new LocalStore('autres', storage).listMembers()).length, 0);
});

test('findInGroup: same edition, other edition, wishlists', () => {
  const items = [
    { member_id: 'max', list: 'collection', ...recordToRow(record()) },
    { member_id: 'lea', list: 'collection', ...recordToRow(record({ sourceId: '9', barcode: '1', year: '1969' })) },
    { member_id: 'tom', list: 'wishlist', ...recordToRow(record({ source: 'MusicBrainz', sourceId: 'x', albumKey: 'mbrg:1', barcode: '' })) },
    { member_id: 'sam', list: 'collection', ...recordToRow(record({ sourceId: '5', albumKey: 'dgm:99', titleKey: 'other|album', barcode: '' })) },
  ];
  const { owners, wishers } = findInGroup([record()], items);
  assert.deepEqual(owners.map((o) => [o.memberId, o.sameEdition]), [['max', true], ['lea', false]]);
  assert.deepEqual(wishers.map((w) => w.memberId), ['tom']);

  // A bare barcode (before the lookup answers) already finds the same pressing.
  const quick = findInGroup([], items, { barcode: '602508007159' });
  assert.deepEqual(quick.owners.map((o) => o.memberId), ['max']);
});

test('SupabaseStore sends the group code header and pages through results', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const from = Number(init.headers.Range?.split('-')[0] ?? 0);
    const rows = url.includes('/items') ? Array.from({ length: from === 0 ? 1000 : 3 }, (_, i) => ({ id: `${from + i}` })) : [];
    return { ok: true, status: 200, json: async () => rows };
  };
  const s = new SupabaseStore('potes', { url: 'https://x.supabase.co/', anonKey: 'anon', fetchImpl });
  const items = await s.listItems();
  assert.equal(items.length, 1003);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://x.supabase.co/rest/v1/items?select=*&order=added_at.desc');
  assert.equal(calls[0].init.headers['x-group-code'], 'potes');
  assert.equal(calls[1].init.headers.Range, '1000-1999');
});

test('SupabaseStore reports database errors in French', async () => {
  const fetchImpl = async () => ({ ok: false, status: 401, json: async () => ({ message: 'Invalid API key' }) });
  const s = new SupabaseStore('potes', { url: 'https://x.supabase.co', anonKey: 'bad', fetchImpl });
  await assert.rejects(s.listMembers(), /Erreur de la base \(401\) Invalid API key/);
  const offline = new SupabaseStore('potes', { url: 'https://x.supabase.co', anonKey: 'a', fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(offline.listMembers(), /Pas de connexion/);
});
