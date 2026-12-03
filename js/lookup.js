// Release lookup by barcode.
// MusicBrainz needs no key and is always used. Discogs is used too when the
// user has saved a personal access token in Settings.

import { barcodeVariants } from './barcode.js';

const MB_SEARCH = 'https://musicbrainz.org/ws/2/release/';
const DISCOGS_SEARCH = 'https://api.discogs.com/database/search';

/**
 * Loose "same album" key built from artist + title, so a pressing found on
 * Discogs matches the same album found on MusicBrainz.
 */
export function titleKey(artist, title) {
  const clean = (s) => String(s ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s*[([][^)\]]*(remaster|edition|deluxe|reissue|anniversary|mono|stereo|version|lp|vinyl)[^)\]]*[)\]]/g, '')
    .replace(/&/g, ' and ')
    .replace(/^the\s+/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  // Discogs writes "Nirvana (2)" for homonyms and "Name*" for name variations.
  const a = clean(String(artist ?? '').replace(/\s*\(\d+\)/g, '').replace(/\*/g, '')).replace(/\s+the$/, '');
  const t = clean(title);
  return a || t ? `${a}|${t}` : '';
}

function joinArtistCredit(credit = []) {
  return credit.map((c) => (c.name ?? c.artist?.name ?? '') + (c.joinphrase ?? '')).join('').trim();
}

function mbFormat(media = []) {
  if (!media.length) return '';
  const counts = new Map();
  for (const m of media) {
    const f = m.format || 'Unknown';
    counts.set(f, (counts.get(f) ?? 0) + 1);
  }
  return [...counts].map(([f, n]) => (n > 1 ? `${n}×${f}` : f)).join(' + ');
}

/** Convert one MusicBrainz search hit to the app's record shape. */
export function normalizeMusicBrainz(release) {
  const labelInfo = release['label-info'] ?? [];
  const labels = [...new Set(labelInfo.map((l) => l.label?.name).filter(Boolean))];
  const catnos = [...new Set(labelInfo.map((l) => l['catalog-number']).filter(Boolean))];
  const artist = joinArtistCredit(release['artist-credit']);
  const rg = release['release-group']?.id;
  return {
    id: `mb:${release.id}`,
    source: 'MusicBrainz',
    sourceId: release.id,
    barcode: release.barcode ?? '',
    title: release.title ?? '',
    artist,
    albumKey: rg ? `mbrg:${rg}` : `mb:${release.id}`,
    titleKey: titleKey(artist, release.title),
    year: (release.date ?? '').slice(0, 4),
    country: release.country ?? '',
    label: labels.join(', '),
    catno: catnos.join(', '),
    format: mbFormat(release.media),
    coverUrl: `https://coverartarchive.org/release/${release.id}/front-250`,
    url: `https://musicbrainz.org/release/${release.id}`,
  };
}

/** Convert one Discogs search hit to the app's record shape. */
export function normalizeDiscogs(result) {
  const full = result.title ?? '';
  const sep = full.indexOf(' - ');
  const artist = sep >= 0 ? full.slice(0, sep) : '';
  const title = sep >= 0 ? full.slice(sep + 3) : full;
  const coverUrl = result.cover_image && !/spacer\.gif$/.test(result.cover_image)
    ? result.cover_image
    : (result.thumb || '');
  return {
    id: `discogs:${result.id}`,
    source: 'Discogs',
    sourceId: String(result.id),
    barcode: (result.barcode ?? []).map((b) => b.replace(/\D/g, '')).find((b) => b.length >= 8) ?? '',
    title,
    artist,
    albumKey: result.master_id ? `dgm:${result.master_id}` : `dg:${result.id}`,
    titleKey: titleKey(artist, title),
    year: result.year ? String(result.year) : '',
    country: result.country ?? '',
    label: [...new Set(result.label ?? [])].join(', '),
    catno: result.catno ?? '',
    format: (result.format ?? []).join(', '),
    coverUrl,
    url: result.uri ? `https://www.discogs.com${result.uri}` : '',
  };
}

export const isVinyl = (r) => /vinyl|\blp\b|\b(7|10|12)"/i.test(r.format);

async function getJson(url, fetchImpl, headers = {}) {
  const res = await fetchImpl(url, { headers: { Accept: 'application/json', ...headers } });
  if (!res.ok) {
    const err = new Error(res.status === 401 ? 'clé Discogs refusée' : res.status === 429 || res.status === 503
      ? 'trop de recherches, réessaie dans un instant' : `erreur ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

const discogsHeaders = (token) => ({ Authorization: `Discogs token=${token}` });

export async function searchMusicBrainz(barcode, { fetchImpl = fetch } = {}) {
  const query = barcodeVariants(barcode).map((b) => `barcode:${b}`).join(' OR ');
  const url = `${MB_SEARCH}?query=${encodeURIComponent(query)}&fmt=json&limit=25`;
  const data = await getJson(url, fetchImpl);
  return (data.releases ?? []).map(normalizeMusicBrainz);
}

export async function searchDiscogs(barcode, token, { fetchImpl = fetch } = {}) {
  const params = new URLSearchParams({ barcode, type: 'release', per_page: '25' });
  const data = await getJson(`${DISCOGS_SEARCH}?${params}`, fetchImpl, discogsHeaders(token));
  return (data.results ?? []).map(normalizeDiscogs);
}

/** Escape Lucene special characters for a MusicBrainz query. */
const luceneEscape = (s) => s.replace(/([+\-&|!(){}[\]^"~*?:\\/])/g, '\\$1');

export async function searchMusicBrainzByName(text, { fetchImpl = fetch } = {}) {
  const words = text.trim().split(/\s+/).filter(Boolean).map(luceneEscape).join(' ');
  const run = async (query) => {
    const url = `${MB_SEARCH}?query=${encodeURIComponent(query)}&fmt=json&limit=50`;
    return ((await getJson(url, fetchImpl)).releases ?? []).map(normalizeMusicBrainz);
  };
  // Ask for vinyl first; if the format filter finds nothing, search without it.
  const vinyl = await run(`(${words}) AND format:vinyl`);
  return vinyl.length ? vinyl : run(words);
}

export async function searchDiscogsByName(text, token, { fetchImpl = fetch } = {}) {
  const params = new URLSearchParams({ q: text.trim(), type: 'release', format: 'Vinyl', per_page: '50' });
  const data = await getJson(`${DISCOGS_SEARCH}?${params}`, fetchImpl, discogsHeaders(token));
  return (data.results ?? []).map(normalizeDiscogs);
}

/**
 * Discogs first when a token is set, MusicBrainz as the fallback (when
 * Discogs fails or finds nothing). Results are filtered to vinyl; when no
 * vinyl edition exists, everything is returned with onlyOtherFormats = true.
 */
async function search(primary, fallback, discogsToken) {
  const errors = [];
  let results = [];
  if (discogsToken) {
    try {
      results = await primary();
    } catch (err) {
      errors.push({ source: 'Discogs', message: err.message });
    }
  }
  if (!results.length) {
    try {
      results = await fallback();
    } catch (err) {
      errors.push({ source: 'MusicBrainz', message: err.message });
    }
  }
  const vinyl = results.filter(isVinyl);
  const onlyOtherFormats = results.length > 0 && vinyl.length === 0;
  return { results: onlyOtherFormats ? results : vinyl, onlyOtherFormats, errors };
}

export function lookupBarcode(barcode, { discogsToken = '', fetchImpl = fetch } = {}) {
  return search(
    () => searchDiscogs(barcode, discogsToken, { fetchImpl }),
    () => searchMusicBrainz(barcode, { fetchImpl }),
    discogsToken,
  );
}

export function lookupByName(text, { discogsToken = '', fetchImpl = fetch } = {}) {
  return search(
    () => searchDiscogsByName(text, discogsToken, { fetchImpl }),
    () => searchMusicBrainzByName(text, { fetchImpl }),
    discogsToken,
  );
}
