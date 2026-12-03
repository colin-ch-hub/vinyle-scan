import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexCatalog, drawPack, groupCollections, tradePossible, realRecordKeys, isHolo, scoreWithHolo } from '../js/packs.js';
import { LocalStore } from '../js/store.js';

const cards = Array.from({ length: 200 }, (_, i) => ({ id: `m${i}`, a: `Artist ${i}`, t: `Album ${i}`, r: i < 100 ? 0 : i < 150 ? 1 : i < 180 ? 2 : i < 195 ? 3 : 4 }));
const idx = indexCatalog({ version: 1, cards });
const pack = (id, member, minute) => ({ id, member_id: member, seed: `s-${id}`, catalog_version: 1, opened_at: `2026-12-03T10:${String(minute).padStart(2, '0')}:00Z` });
const packs = [pack('a1', 'A', 1), pack('b1', 'B', 2)];
const aCard = drawPack('s-a1', idx, 1)[0].id;
const bCard = drawPack('s-b1', idx, 1)[0].id;
const trade = (over) => ({ id: 't1', from_member: 'A', to_member: 'B', give_card: aCard, want_card: bCard, status: 'accepted', created_at: '2026-12-03T10:03:00Z', decided_at: '2026-12-03T10:04:00Z', ...over });

test('an accepted trade moves one copy each way', () => {
  const before = groupCollections(packs, [], idx).byMember;
  const { byMember, applied } = groupCollections(packs, [trade()], idx);
  assert.ok(applied.has('t1'));
  const count = (m, id) => m.get(id)?.count ?? 0;
  assert.equal(count(byMember.get('A'), aCard), count(before.get('A'), aCard) - 1);
  assert.equal(count(byMember.get('B'), aCard), count(before.get('B'), aCard) + 1);
  assert.equal(count(byMember.get('A'), bCard), count(before.get('A'), bCard) + 1);
  const total = (m) => [...m.values()].reduce((s, e) => s + e.count, 0);
  assert.equal(total(byMember.get('A')) + total(byMember.get('B')), 10);
});

test('a forged trade (card not owned) is ignored', () => {
  const { byMember, applied } = groupCollections(packs, [trade({ give_card: 'nope' })], idx);
  assert.equal(applied.size, 0);
  assert.deepEqual([...byMember.get('A').keys()].sort(), [...groupCollections(packs, [], idx).byMember.get('A').keys()].sort());
});

test('a trade accepted before the cards existed is ignored; pending trades are not applied', () => {
  const early = trade({ decided_at: '2026-12-03T10:00:30Z' });
  assert.equal(groupCollections(packs, [early], idx).applied.size, 0);
  const pending = trade({ status: 'pending', decided_at: null });
  const { byMember, applied } = groupCollections(packs, [pending], idx);
  assert.equal(applied.size, 0);
  assert.ok(tradePossible(pending, byMember));
  assert.ok(!tradePossible({ ...pending, give_card: 'nope' }, byMember));
});

test('the same card cannot be traded away twice', () => {
  const owned = groupCollections(packs, [], idx).byMember.get('A').get(aCard).count;
  const trades = Array.from({ length: owned + 1 }, (_, i) => trade({ id: `t${i}`, decided_at: `2026-12-03T10:0${4 + i}:00Z`, want_card: bCard }));
  // B only has a limited number of bCard too: the replay stops when either side runs out.
  const { applied } = groupCollections(packs, trades, idx);
  assert.ok(applied.size <= owned);
});

test('holo: real record with the same Discogs master or artist + title', () => {
  const keys = realRecordKeys([{ album_key: 'dgm:5', title_key: 'x|y' }, { album_key: 'mbrg:abc', title_key: 'artist 7|album 7' }]);
  assert.ok(isHolo(cards[5], keys));
  assert.ok(isHolo(cards[7], keys));
  assert.ok(!isHolo(cards[8], keys));
  const owned = new Map([[cards[5].id, { card: cards[5] }], [cards[150].id, { card: cards[150] }]]);
  assert.equal(scoreWithHolo(owned, keys), 1 * 2 + 10);
});

test('LocalStore trades: propose, accept once, only by the receiver', async () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const s = new LocalStore('g', storage);
  const t = await s.proposeTrade('A', 'B', 'm1', 'm2');
  await assert.rejects(() => s.respondTrade(t.id, 'A', 'accept'));
  const done = await s.respondTrade(t.id, 'B', 'accept');
  assert.equal(done.status, 'accepted');
  assert.ok(done.decided_at);
  await assert.rejects(() => s.respondTrade(t.id, 'B', 'decline'), /déjà terminé/);
  assert.equal((await s.listTrades()).length, 1);
});
