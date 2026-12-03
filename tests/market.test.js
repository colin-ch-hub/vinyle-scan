import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Market, collectionStats, parseRelease, euros } from '../js/market.js';

const memStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
const release = { id: 42, lowest_price: 18.5, num_for_sale: 12, genres: ['Rock'], styles: ['Britpop'], community: { have: 900, want: 300 } };

test('parseRelease keeps price, genres and community', () => {
  assert.deepEqual(parseRelease(release), { releaseId: '42', price: 18.5, forSale: 12, genres: ['Rock'], styles: ['Britpop'], have: 900, want: 300 });
  assert.equal(parseRelease({ id: 1 }).price, null);
  assert.equal(euros(18.5), '18,50 €');
  assert.equal(euros(20), '20 €');
});

test('Discogs items use their release id; MusicBrainz ones need a token and a barcode', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('/database/search')) return { ok: true, status: 200, json: async () => ({ results: [{ id: 7, format: ['CD'] }, { id: 42, format: ['Vinyl', 'LP'] }] }) };
    return { ok: true, status: 200, json: async () => release };
  };
  let token = '';
  const m = new Market({ getToken: () => token, fetchImpl, storage: memStorage() });
  const dg = { source: 'Discogs', source_id: '42', barcode: '' };
  const mb = { source: 'MusicBrainz', source_id: 'abc', barcode: '5099902987125' };
  assert.ok(m.canLookUp(dg));
  assert.ok(!m.canLookUp(mb));
  assert.equal((await m.lookUp(dg)).price, 18.5);
  assert.match(calls[0], /\/releases\/42\?curr_abbr=EUR/);
  assert.equal(m.cached(dg).forSale, 12);
  await m.lookUp(dg);
  assert.equal(calls.length, 1, 'cached');
  token = 't';
  assert.ok(m.canLookUp(mb));
  assert.equal((await m.lookUp(mb)).releaseId, '42');
  assert.match(calls[1], /barcode=5099902987125/);
  assert.match(calls[2], /\/releases\/42/);
});

test('collection stats', () => {
  const items = [
    { source: 'Discogs', source_id: '1', artist: 'Oasis', title: 'A', year: '1994', label: 'Creation, Sony' },
    { source: 'Discogs', source_id: '2', artist: 'Oasis', title: 'B', year: '1995', label: 'Creation' },
    { source: 'MusicBrainz', source_id: 'x', artist: 'Blur', title: 'C', year: '1979', label: '' },
  ];
  const info = { 'Discogs:1': { price: 10, genres: ['Rock'], have: 100, want: 300 }, 'Discogs:2': { price: 25.5, genres: ['Rock', 'Pop'], have: 1000, want: 100 } };
  const st = collectionStats(items, (i) => info[`${i.source}:${i.source_id}`]);
  assert.equal(st.value, 35.5);
  assert.equal(st.priced, 2);
  assert.equal(st.top[0].item.title, 'B');
  assert.deepEqual(st.decades, [['1970s', 1], ['1990s', 2]]);
  assert.deepEqual(st.genres[0], ['Rock', 2]);
  assert.deepEqual(st.artists[0], ['Oasis', 2]);
  assert.deepEqual(st.labels, [['Creation', 2]]);
  assert.equal(st.coveted.item.title, 'A');
});
