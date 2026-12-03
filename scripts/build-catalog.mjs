// Builds data/catalog-v<N>.json: a few thousand well-known albums from
// Discogs, each with a rarity tier based on how many people own it versus
// how many want it. Runs in GitHub Actions with the DISCOGS_TOKEN secret.
//
// A published catalog must never change (packs are re-derived from it):
// to change the catalog, bump CATALOG_VERSION in js/packs.js and here.

import { writeFile, mkdir, access } from 'node:fs/promises';

const VERSION = 1;
const TOKEN = process.env.DISCOGS_TOKEN;
const OUT = new URL(`../data/catalog-v${VERSION}.json`, import.meta.url);
const GENRES = ['Rock', 'Electronic', 'Pop', 'Funk / Soul', 'Jazz', 'Hip Hop', 'Folk, World, & Country',
  'Reggae', 'Latin', 'Blues', 'Classical', 'Stage & Screen'];
const PAGES_PER_GENRE = Number(process.env.PAGES_PER_GENRE ?? 8);
const MIN_HAVE = 250;
const PER_GENRE_CAP = { Rock: 900, Electronic: 450, Pop: 450, 'Funk / Soul': 350, Jazz: 350, 'Hip Hop': 300 };
const DEFAULT_CAP = 150;
// Share of the catalog per tier, from the most coveted down.
const TIERS = [{ r: 4, share: 0.03 }, { r: 3, share: 0.07 }, { r: 2, share: 0.15 }, { r: 1, share: 0.25 }, { r: 0, share: 1 }];

if (await access(OUT).then(() => true, () => false)) {
  console.log(`data/catalog-v${VERSION}.json existe déjà : un catalogue publié ne doit plus changer.`);
  process.exit(0);
}

if (!TOKEN) {
  console.error('DISCOGS_TOKEN manquant : ajoute-le dans Settings → Secrets and variables → Actions.');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function discogs(path, params) {
  const url = `https://api.discogs.com${path}?${new URLSearchParams(params)}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, {
      headers: { Authorization: `Discogs token=${TOKEN}`, 'User-Agent': 'VinyleScanCatalog/1.0' },
    });
    const remaining = Number(res.headers.get('x-discogs-ratelimit-remaining') ?? 10);
    if (res.status === 429) { await sleep(15000); continue; }
    if (!res.ok) throw new Error(`${res.status} ${url.replace(TOKEN, '***')}: ${(await res.text()).slice(0, 200)}`);
    await sleep(remaining < 5 ? 5000 : 1100); // stay under 60 requests/minute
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

const all = new Map();
let missingCommunity = 0;
for (const genre of GENRES) {
  const picked = [];
  for (let page = 1; page <= PAGES_PER_GENRE; page++) {
    const data = await discogs('/database/search', {
      type: 'master', genre, per_page: '100', page: String(page), sort: 'have', sort_order: 'desc',
    });
    for (const m of data.results ?? []) {
      if (!m.community) missingCommunity++;
      const card = toCard(m, genre);
      if (card.h >= MIN_HAVE && card.c && card.t && card.a && !all.has(card.id)) picked.push(card);
    }
    console.log(`${genre} p${page}/${data.pagination?.pages ?? '?'} : ${picked.length} retenus`);
    if (page >= (data.pagination?.pages ?? 0)) break;
  }
  picked.sort((a, b) => b.h - a.h);
  for (const card of picked.slice(0, PER_GENRE_CAP[genre] ?? DEFAULT_CAP)) all.set(card.id, card);
}

const cards = [...all.values()];
if (cards.length < 500) {
  console.error(`Seulement ${cards.length} disques (community manquant sur ${missingCommunity} résultats). Catalogue non écrit.`);
  process.exit(1);
}

// Coveted = many people want it compared with how many own it.
const score = (c) => c.w / (c.h + 300);
cards.sort((a, b) => score(b) - score(a));
let start = 0;
for (const tier of TIERS) {
  const end = tier.share >= 1 ? cards.length : start + Math.round(cards.length * tier.share);
  for (let i = start; i < end; i++) cards[i].r = tier.r;
  start = end;
}
cards.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));

const counts = [0, 1, 2, 3, 4].map((r) => cards.filter((c) => c.r === r).length);
console.log(`Catalogue v${VERSION} : ${cards.length} disques, par rareté ${counts.join(' / ')}`);
console.log('Légendaires :', cards.filter((c) => c.r === 4).slice(0, 15).map((c) => `${c.a} – ${c.t}`).join(' | '));

await mkdir(new URL('../data/', import.meta.url), { recursive: true });
await writeFile(OUT, JSON.stringify({ version: VERSION, source: 'Discogs', generatedAt: new Date().toISOString(), cards }));
