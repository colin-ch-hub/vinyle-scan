import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { upgradeCatalog, isOasis } from '../scripts/catalog-lib.mjs';
import { indexCatalog, drawPack, collectionFromPacks } from '../js/packs.js';

const v1 = JSON.parse(await readFile(new URL('../data/catalog-v1.json', import.meta.url), 'utf8'));
const extra = [{ id: 'm999999', t: 'Dig Out Your Soul', a: 'Oasis', y: 2008, g: 'Rock', c: 'https://x', h: 9000, w: 900 }];
const v2 = upgradeCatalog(v1, { extraCards: extra, rarityOverride: (c) => (isOasis(c) ? 5 : undefined) });

test('v2 marks every Oasis album ultra and keeps the v1 rarity aside', () => {
  assert.equal(v2.version, 2);
  const oasis = v2.cards.filter(isOasis);
  assert.ok(oasis.length >= 5);
  assert.ok(oasis.every((c) => c.r === 5));
  const morning = v2.cards.find((c) => c.t.includes('Morning Glory'));
  assert.equal(morning.r1, 1);
  assert.equal(v2.cards.at(-1).id, 'm999999');
  assert.equal(v2.cards.at(-1).r1, undefined);
});

test('packs opened with v1 give exactly the same records with the v2 file', () => {
  const idx1 = indexCatalog(v1);
  const idx2 = indexCatalog(v2);
  for (let i = 0; i < 3000; i++) {
    const a = drawPack(`seed-${i}`, idx1, 1).map((c) => c.id).sort();
    const b = drawPack(`seed-${i}`, idx2, 1).map((c) => c.id).sort();
    assert.deepEqual(a, b, `seed-${i}`);
  }
});

test('v2 packs can contain ultra cards; v1 packs never get the new album', () => {
  const idx2 = indexCatalog(v2);
  let ultra = 0;
  for (let i = 0; i < 20000; i++) ultra += drawPack(`u${i}`, idx2, 2).filter((c) => c.r === 5).length;
  assert.ok(ultra > 50 && ultra < 250, `ultra cards: ${ultra} / 100000`);
  const packs = Array.from({ length: 2000 }, (_, i) => ({ id: `p${i}`, seed: `old${i}`, catalog_version: 1, opened_at: `2026-12-03T10:${String(i % 60).padStart(2, '0')}:00Z` }));
  assert.ok(!collectionFromPacks(packs, idx2).has('m999999'));
});

test('new cards get tiers with the v1 shares', async () => {
  const { assignTiers } = await import('../scripts/catalog-lib.mjs');
  const cards = assignTiers(Array.from({ length: 1000 }, (_, i) => ({ h: 1000, w: i })));
  const n = (r) => cards.filter((c) => c.r === r).length;
  assert.deepEqual([n(4), n(3), n(2), n(1), n(0)], [30, 70, 150, 250, 500]);
  assert.equal(cards[999].r, 4);
  assert.equal(cards[0].r, 0);
});

test('latest catalog file keeps every older pack identical', async () => {
  const { readdir } = await import('node:fs/promises');
  const files = (await readdir(new URL('../data/', import.meta.url))).filter((f) => /^catalog-v\d+\.json$/.test(f));
  const latest = Math.max(...files.map((f) => Number(/\d+/.exec(f)[0])));
  if (latest < 3) return;
  const read = async (v) => JSON.parse(await readFile(new URL(`../data/catalog-v${v}.json`, import.meta.url), 'utf8'));
  const last = indexCatalog(await read(latest));
  for (let v = 1; v < latest; v++) {
    const old = indexCatalog(await read(v));
    for (let i = 0; i < 1000; i++) {
      assert.deepEqual(drawPack(`k${i}`, last, v).map((c) => c.id).sort(), drawPack(`k${i}`, old, v).map((c) => c.id).sort());
    }
  }
});
