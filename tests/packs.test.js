import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rng, indexCatalog, drawPack, collectionFromPacks, newCardIds, parisDay, collectionScore, RARITIES } from '../js/packs.js';

const catalog = indexCatalog({
  version: 1,
  cards: Array.from({ length: 500 }, (_, i) => ({ id: `m${i}`, t: `T${i}`, a: `A${i}`, r: i < 250 ? 0 : i < 375 ? 1 : i < 450 ? 2 : i < 490 ? 3 : 4 })),
});

test('rng is deterministic and in [0, 1)', () => {
  const a = rng('seed'); const b = rng('seed');
  const xs = Array.from({ length: 100 }, () => a());
  assert.deepEqual(xs, Array.from({ length: 100 }, () => b()));
  assert.ok(xs.every((x) => x >= 0 && x < 1));
  assert.notDeepEqual(xs.slice(0, 5), Array.from({ length: 5 }, rng('other')));
});

test('a pack has 5 cards, same seed = same pack, at least one uncommon', () => {
  for (let i = 0; i < 200; i++) {
    const p = drawPack(`s${i}`, catalog);
    assert.equal(p.length, 5);
    assert.ok(p.some((c) => c.r >= 1));
    assert.deepEqual(p, drawPack(`s${i}`, catalog));
    assert.deepEqual(p.map((c) => c.r), p.map((c) => c.r).slice().sort());
  }
});

test('rarity distribution roughly follows the weights', () => {
  const counts = RARITIES.map(() => 0);
  for (let i = 0; i < 20000; i++) for (const c of drawPack(`d${i}`, catalog)) counts[c.r]++;
  const total = counts.reduce((s, n) => s + n, 0);
  const share = counts.map((n) => n / total);
  assert.ok(share[0] > 0.45 && share[0] < 0.55, `common ${share[0]}`);
  assert.ok(share[4] > 0.003 && share[4] < 0.012, `legendary ${share[4]}`);
});

test('collection counts duplicates and ignores other catalog versions', () => {
  const packs = [
    { id: 'a', seed: 'x', catalog_version: 1, opened_at: '2026-12-03T10:00:00Z' },
    { id: 'b', seed: 'x', catalog_version: 1, opened_at: '2026-12-03T11:00:00Z' },
    { id: 'c', seed: 'y', catalog_version: 2, opened_at: '2026-12-03T12:00:00Z' },
  ];
  const owned = collectionFromPacks(packs, catalog);
  const total = [...owned.values()].reduce((s, e) => s + e.count, 0);
  assert.equal(total, 10);
  assert.ok([...owned.values()].every((e) => e.count >= 2));
  assert.equal(newCardIds(packs[1], packs, catalog).size, 0, 'second identical pack brings nothing new');
  assert.ok(newCardIds(packs[0], packs, catalog).size > 0);
  assert.ok(collectionScore(owned) > 0);
});

test('parisDay uses the Paris calendar day', () => {
  assert.equal(parisDay(new Date('2026-12-03T23:30:00Z')), '2026-12-04');
  assert.equal(parisDay(new Date('2026-07-03T21:30:00Z')), '2026-07-03');
});
