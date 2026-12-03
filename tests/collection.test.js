import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Collection, toCsv } from '../js/collection.js';

class MemoryStorage {
  #data = new Map();
  getItem(k) { return this.#data.has(k) ? this.#data.get(k) : null; }
  setItem(k, v) { this.#data.set(k, String(v)); }
}

const rec = (id, extra = {}) => ({ id, title: `Title ${id}`, artist: 'Artist', year: '1970', ...extra });

test('add, dedupe, persist, update, remove', () => {
  const storage = new MemoryStorage();
  const c = new Collection(storage);
  assert.ok(c.add(rec('mb:1')));
  assert.ok(!c.add(rec('mb:1')));
  assert.ok(c.update('mb:1', { notes: 'gatefold', id: 'hacked' }));

  const reloaded = new Collection(storage);
  assert.equal(reloaded.items.length, 1);
  assert.equal(reloaded.get('mb:1').notes, 'gatefold');
  assert.ok(reloaded.remove('mb:1'));
  assert.equal(new Collection(storage).items.length, 0);
});

test('corrupt storage starts empty', () => {
  const storage = new MemoryStorage();
  storage.setItem('vinyle-scan.collection.v1', '{nope');
  assert.deepEqual(new Collection(storage).items, []);
});

test('query filters and sorts', () => {
  const c = new Collection(new MemoryStorage());
  c.add(rec('a', { artist: 'Nina Simone', title: 'Pastel Blues', year: '1965' }));
  c.add(rec('b', { artist: 'Miles Davis', title: 'Kind of Blue', year: '1959', catno: 'CS 8163' }));
  c.add(rec('c', { artist: 'miles davis', title: 'Bitches Brew', year: '1970' }));
  assert.deepEqual(c.query('blue').map((i) => i.id), ['b', 'a']);
  assert.deepEqual(c.query('cs 8163').map((i) => i.id), ['b']);
  assert.deepEqual(c.query('', 'artist').map((i) => i.id), ['b', 'c', 'a']);
  assert.deepEqual(c.query('', 'year').map((i) => i.id), ['b', 'a', 'c']);
});

test('import merges new records only', () => {
  const c = new Collection(new MemoryStorage());
  c.add(rec('a'));
  assert.equal(c.import([rec('a'), rec('b'), { nope: true }, null]), 1);
  assert.equal(c.items.length, 2);
  assert.throws(() => c.import({}));
});

test('toCsv quotes and neutralises formulas', () => {
  const csv = toCsv([rec('a', { title: 'Hello, "World"', notes: '=HYPERLINK("x")' })]);
  const [header, row] = csv.trim().split('\r\n');
  assert.ok(header.startsWith('artist,title,year'));
  assert.ok(row.includes('"Hello, ""World"""'));
  assert.ok(row.includes(`"'=HYPERLINK(""x"")"`));
});
