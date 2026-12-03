// Release lookup by barcode.
// MusicBrainz needs no key and is always used. Discogs is used too when the
// user has saved a personal access token in Settings.

import { barcodeVariants } from './barcode.js';

const MB_SEARCH = 'https://musicbrainz.org/ws/2/release/';
const DISCOGS_SEARCH = 'https://api.discogs.com/database/search';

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
  return {
    id: `mb:${release.id}`,
    source: 'MusicBrainz',
    sourceId: release.id,
    barcode: release.barcode ?? '',
    title: release.title ?? '',
    artist: joinArtistCredit(release['artist-credit']),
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
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

export async function searchMusicBrainz(barcode, { fetchImpl = fetch } = {}) {
  const query = barcodeVariants(barcode).map((b) => `barcode:${b}`).join(' OR ');
  const url = `${MB_SEARCH}?query=${encodeURIComponent(query)}&fmt=json&limit=25`;
  const data = await getJson(url, fetchImpl);
  return (data.releases ?? []).map(normalizeMusicBrainz);
}

export async function searchDiscogs(barcode, token, { fetchImpl = fetch } = {}) {
  const params = new URLSearchParams({ barcode, type: 'release', per_page: '25' });
  const data = await getJson(`${DISCOGS_SEARCH}?${params}`, fetchImpl, {
    Authorization: `Discogs token=${token}`,
  });
  return (data.results ?? []).map(normalizeDiscogs);
}

/**
 * Search every configured source. Returns { results, errors } where results
 * are vinyl-first and errors lists the sources that failed.
 */
export async function lookupBarcode(barcode, { discogsToken = '', fetchImpl = fetch } = {}) {
  const jobs = [['MusicBrainz', searchMusicBrainz(barcode, { fetchImpl })]];
  if (discogsToken) jobs.unshift(['Discogs', searchDiscogs(barcode, discogsToken, { fetchImpl })]);

  const settled = await Promise.allSettled(jobs.map(([, p]) => p));
  const results = [];
  const errors = [];
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') results.push(...s.value);
    else errors.push({ source: jobs[i][0], message: s.reason?.message ?? String(s.reason) });
  });

  // Stable sort: vinyl pressings first, otherwise keep source order.
  const ranked = results
    .map((r, i) => ({ r, i }))
    .sort((a, b) => Number(isVinyl(b.r)) - Number(isVinyl(a.r)) || a.i - b.i)
    .map(({ r }) => r);
  return { results: ranked, errors };
}
