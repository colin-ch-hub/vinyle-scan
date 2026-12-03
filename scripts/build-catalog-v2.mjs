// Catalog v2 = catalog v1 + every Oasis album as "Ultra légendaire" (rarity 5).
// Packs opened with v1 are still drawn from v1 (kept inside v2 as `r1`).
// Runs in GitHub Actions with the DISCOGS_TOKEN secret.

import { readFile, writeFile, access } from 'node:fs/promises';
import { upgradeCatalog, isOasis } from './catalog-lib.mjs';

const TOKEN = process.env.DISCOGS_TOKEN;
const IN = new URL('../data/catalog-v1.json', import.meta.url);
const OUT = new URL('../data/catalog-v2.json', import.meta.url);
const ULTRA = 5;
const MIN_HAVE = 1500; // skips bootlegs and obscure releases

if (await access(OUT).then(() => true, () => false)) {
  console.log('data/catalog-v2.json existe déjà : un catalogue publié ne doit plus changer.');
  process.exit(0);
}
if (!TOKEN) {
  console.error('DISCOGS_TOKEN manquant.');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function discogs(path, params) {
  const url = `https://api.discogs.com${path}?${new URLSearchParams(params)}`;
  const res = await fetch(url, { headers: { Authorization: `Discogs token=${TOKEN}`, 'User-Agent': 'VinyleScanCatalog/1.0' } });
  if (!res.ok) throw new Error(`${res.status} ${path}: ${(await res.text()).slice(0, 200)}`);
  await sleep(1100);
  return res.json();
}

const v1 = JSON.parse(await readFile(IN, 'utf8'));
const oasis = [];
for (let page = 1; page <= 3; page++) {
  const data = await discogs('/database/search', { type: 'master', artist: 'Oasis', per_page: '100', page: String(page) });
  for (const m of data.results ?? []) {
    const full = m.title ?? '';
    const sep = full.indexOf(' - ');
    const artist = sep >= 0 ? full.slice(0, sep).replace(/\s*\(\d+\)/g, '').trim() : '';
    const formats = (m.format ?? []).join(' ');
    const have = m.community?.have ?? 0;
    const keep = /^oasis$/i.test(artist) && /Album|Compilation/i.test(formats) && !/Single|EP\b|Promo/i.test(formats) && have >= MIN_HAVE;
    console.log(`${keep ? '✓' : '·'} ${full} [${formats}] have=${have}`);
    if (keep) {
      oasis.push({
        id: `m${m.master_id || m.id}`, t: full.slice(sep + 3).trim(), a: 'Oasis', y: Number(m.year) || null,
        g: 'Rock', c: m.cover_image && !/spacer\.gif$/.test(m.cover_image) ? m.cover_image : (m.thumb || ''),
        h: have, w: m.community?.want ?? 0,
      });
    }
  }
  if (page >= (data.pagination?.pages ?? 0)) break;
}

const v2 = upgradeCatalog(v1, { extraCards: oasis, rarityOverride: (c) => (isOasis(c) ? ULTRA : undefined) });
const ultras = v2.cards.filter((c) => c.r === ULTRA);
console.log(`Catalogue v2 : ${v2.cards.length} disques, ${ultras.length} Ultra légendaires :`);
for (const c of ultras) console.log(`  ${c.a} – ${c.t} (${c.y})`);
if (ultras.length < 4) {
  console.error('Moins de 4 albums Oasis trouvés : catalogue non écrit.');
  process.exit(1);
}
await writeFile(OUT, JSON.stringify(v2));
