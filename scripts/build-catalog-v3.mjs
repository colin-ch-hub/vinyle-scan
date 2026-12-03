// Catalog v3 = catalog v2 + many more albums (about 16 000 in all), so packs
// keep surprising. Existing cards keep their rarity; packs opened with v1 or
// v2 are still drawn exactly as before (their rarities stay in `r1`, `r2`).
// New cards get tiers with the same rule and shares as v1 (how coveted they are).
// Runs in GitHub Actions with the DISCOGS_TOKEN secret.

import { readFile, writeFile, access } from 'node:fs/promises';
import { upgradeCatalog, isOasis, assignTiers } from './catalog-lib.mjs';

const TOKEN = process.env.DISCOGS_TOKEN;
const IN = new URL('../data/catalog-v2.json', import.meta.url);
const OUT = new URL('../data/catalog-v3.json', import.meta.url);
const MIN_HAVE = 150;
const MAX_PAGES = 90;
// Target size of each genre in the whole catalog (existing cards included).
const TARGET = {
  Rock: 4000, Electronic: 2600, Pop: 2000, 'Funk / Soul': 1600, Jazz: 1600, 'Hip Hop': 1300,
  'Folk, World, & Country': 1000, Reggae: 600, Latin: 600, Blues: 500, Classical: 500, 'Stage & Screen': 400,
};

if (await access(OUT).then(() => true, () => false)) {
  console.log('data/catalog-v3.json existe déjà : un catalogue publié ne doit plus changer.');
  process.exit(0);
}
if (!TOKEN) {
  console.error('DISCOGS_TOKEN manquant.');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function discogs(path, params) {
  const url = `https://api.discogs.com${path}?${new URLSearchParams(params)}`;
  for (let attempt = 0; attempt < 6; attempt++) {
    let res;
    try {
      res = await fetch(url, { headers: { Authorization: `Discogs token=${TOKEN}`, 'User-Agent': 'VinyleScanCatalog/1.0' } });
    } catch { await sleep(5000); continue; }
    const remaining = Number(res.headers.get('x-discogs-ratelimit-remaining') ?? 10);
    if (res.status === 429 || res.status >= 500) { await sleep(15000); continue; }
    if (!res.ok) throw new Error(`${res.status} ${path}: ${(await res.text()).slice(0, 200)}`);
    await sleep(remaining < 5 ? 5000 : 1100);
    return res.json();
  }
  throw new Error(`Trop de refus de Discogs pour ${path}`);
}

const cleanArtist = (s) => s.replace(/\s*\(\d+\)/g, '').replace(/\*/g, '').trim();
function toCard(m, genre) {
  const full = m.title ?? '';
  const sep = full.indexOf(' - ');
  const cover = m.cover_image && !/spacer\.gif$/.test(m.cover_image) ? m.cover_image : (m.thumb || '');
  return {
    id: `m${m.master_id || m.id}`,
    t: sep >= 0 ? full.slice(sep + 3) : full,
    a: sep >= 0 ? cleanArtist(full.slice(0, sep)) : '',
    y: Number(m.year) || null,
    g: genre,
    c: cover,
    h: m.community?.have ?? 0,
    w: m.community?.want ?? 0,
  };
}

const v2 = JSON.parse(await readFile(IN, 'utf8'));
const known = new Set(v2.cards.map((c) => c.id));

const extra = [];
for (const [genre, target] of Object.entries(TARGET)) {
  let have = v2.cards.filter((c) => c.g === genre).length;
  const start = have;
  for (let page = 1; page <= MAX_PAGES && have < target; page++) {
    const data = await discogs('/database/search', {
      type: 'master', genre, per_page: '100', page: String(page), sort: 'have', sort_order: 'desc',
    });
    const results = data.results ?? [];
    for (const m of results) {
      const card = toCard(m, genre);
      if (have >= target || known.has(card.id)) continue;
      if (card.h < MIN_HAVE || !card.c || !card.t || !card.a || isOasis(card)) continue;
      known.add(card.id);
      extra.push(card);
      have++;
    }
    const lowest = results.at(-1)?.community?.have ?? 0;
    if (page % 10 === 0 || have >= target) console.log(`${genre} p${page} : ${have}/${target} (plus petit have ${lowest})`);
    if (!results.length || lowest < MIN_HAVE || page >= (data.pagination?.pages ?? 0)) break;
  }
  console.log(`${genre} : ${start} → ${have}`);
}

assignTiers(extra);
const v3 = upgradeCatalog(v2, { extraCards: extra, rarityOverride: (c) => (isOasis(c) ? 5 : undefined) });
const counts = [0, 1, 2, 3, 4, 5].map((r) => v3.cards.filter((c) => c.r === r).length);
console.log(`Catalogue v3 : ${v3.cards.length} disques (+${extra.length}), par rareté ${counts.join(' / ')}`);
if (extra.length < 2000) {
  console.error('Moins de 2000 nouveaux disques : catalogue non écrit.');
  process.exit(1);
}
await writeFile(OUT, JSON.stringify(v3));
