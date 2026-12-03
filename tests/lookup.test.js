import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeMusicBrainz, normalizeDiscogs, lookupBarcode, lookupByName, isVinyl, titleKey,
} from '../js/lookup.js';

const mbRelease = {
  id: 'b84ee12a-09ef-421b-82de-0441a926375b',
  title: 'Abbey Road',
  date: '2019-09-27',
  country: 'XE',
  barcode: '602508007159',
  'release-group': { id: 'rg-abbey' },
  'artist-credit': [{ name: 'The Beatles', joinphrase: '' }],
  'label-info': [{ 'catalog-number': '0602508007159', label: { name: 'Apple Records' } }],
  media: [{ format: '12" Vinyl', 'track-count': 17 }],
};

const discogsResult = {
  id: 14203433,
  master_id: 24047,
  title: 'The Beatles - Abbey Road',
  year: '2019',
  country: 'Europe',
  label: ['Apple Records', 'Apple Records', 'Universal'],
  catno: '0602508007159',
  format: ['Vinyl', 'LP', 'Album', 'Reissue'],
  barcode: ['6 02508 00715 9', 'LC 01074'],
  cover_image: 'https://i.discogs.com/cover.jpg',
  thumb: 'https://i.discogs.com/thumb.jpg',
  uri: '/release/14203433-The-Beatles-Abbey-Road',
};

test('normalizeMusicBrainz', () => {
  const r = normalizeMusicBrainz(mbRelease);
  assert.equal(r.id, 'mb:b84ee12a-09ef-421b-82de-0441a926375b');
  assert.equal(r.artist, 'The Beatles');
  assert.equal(r.albumKey, 'mbrg:rg-abbey');
  assert.equal(r.titleKey, 'beatles|abbey road');
  assert.equal(r.year, '2019');
  assert.equal(r.format, '12" Vinyl');
  assert.ok(isVinyl(r));
});

test('MusicBrainz multi-disc formats and joined credits', () => {
  const r = normalizeMusicBrainz({
    id: 'x', title: 'T',
    'artist-credit': [{ name: 'A', joinphrase: ' & ' }, { name: 'B' }],
    media: [{ format: '12" Vinyl' }, { format: '12" Vinyl' }, { format: 'CD' }],
  });
  assert.equal(r.artist, 'A & B');
  assert.equal(r.format, '2×12" Vinyl + CD');
});

test('normalizeDiscogs', () => {
  const r = normalizeDiscogs(discogsResult);
  assert.equal(r.artist, 'The Beatles');
  assert.equal(r.title, 'Abbey Road');
  assert.equal(r.albumKey, 'dgm:24047');
  assert.equal(r.titleKey, normalizeMusicBrainz(mbRelease).titleKey, 'same album across sources');
  assert.equal(r.label, 'Apple Records, Universal');
  assert.equal(r.barcode, '602508007159');
  assert.ok(isVinyl(r));
});

test('titleKey ignores case, accents, "The", reissue notes and Discogs suffixes', () => {
  assert.equal(titleKey('The Beatles', 'Abbey Road (Remastered 2019)'), 'beatles|abbey road');
  assert.equal(titleKey('Beatles, The', 'Abbey Road'), 'beatles|abbey road');
  assert.equal(titleKey('Nirvana (2)', 'Nevermind'), 'nirvana|nevermind');
  assert.equal(titleKey('Björk', 'Début'), 'bjork|debut');
  assert.equal(titleKey('', ''), '');
});

function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url: decodeURIComponent(url), init });
    for (const [match, body] of routes) {
      if (decodeURIComponent(url).includes(match)) {
        if (body instanceof Error) throw body;
        if (typeof body === 'number') return { ok: false, status: body, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => (typeof body === 'function' ? body() : body) };
      }
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { impl, calls };
}

test('without a Discogs token: MusicBrainz, both barcode spellings, vinyl only', async () => {
  const cd = { ...mbRelease, id: 'cd', media: [{ format: 'CD' }] };
  const { impl, calls } = fakeFetch([['musicbrainz.org', { releases: [cd, mbRelease] }]]);
  const { results, onlyOtherFormats, errors } = await lookupBarcode('602508007159', { fetchImpl: impl });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /barcode:602508007159 OR barcode:0602508007159/);
  assert.deepEqual(results.map((r) => r.sourceId), [mbRelease.id]);
  assert.equal(onlyOtherFormats, false);
  assert.deepEqual(errors, []);
});

test('only non-vinyl editions: they are returned and flagged', async () => {
  const cd = { ...mbRelease, id: 'cd', media: [{ format: 'CD' }] };
  const { impl } = fakeFetch([['musicbrainz.org', { releases: [cd] }]]);
  const { results, onlyOtherFormats } = await lookupBarcode('602508007159', { fetchImpl: impl });
  assert.equal(results.length, 1);
  assert.equal(onlyOtherFormats, true);
});

test('with a token: Discogs first, MusicBrainz not called when Discogs answers', async () => {
  const { impl, calls } = fakeFetch([['api.discogs.com', { results: [discogsResult] }], ['musicbrainz.org', { releases: [] }]]);
  const { results } = await lookupBarcode('602508007159', { discogsToken: 'abc', fetchImpl: impl });
  assert.equal(results[0].source, 'Discogs');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers.Authorization, 'Discogs token=abc');
  assert.ok(!calls[0].url.includes('abc'), 'token must not be in the URL');
});

test('with a token: falls back to MusicBrainz when Discogs fails', async () => {
  const { impl } = fakeFetch([['api.discogs.com', 401], ['musicbrainz.org', { releases: [mbRelease] }]]);
  const { results, errors } = await lookupBarcode('602508007159', { discogsToken: 'bad', fetchImpl: impl });
  assert.equal(results[0].source, 'MusicBrainz');
  assert.deepEqual(errors, [{ source: 'Discogs', message: 'clé Discogs refusée' }]);
});

test('name search: vinyl filter first, retried without it when empty', async () => {
  let n = 0;
  const { impl, calls } = fakeFetch([['musicbrainz.org', () => (n++ === 0 ? { releases: [] } : { releases: [mbRelease] })]]);
  const { results } = await lookupByName('beatles abbey: road', { fetchImpl: impl });
  assert.equal(results.length, 1);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /query=\(beatles abbey\\: road\) AND format:vinyl/);
  assert.match(calls[1].url, /query=beatles abbey\\: road&/);
});

test('name search on Discogs asks for vinyl', async () => {
  const { impl, calls } = fakeFetch([['api.discogs.com', { results: [discogsResult] }]]);
  await lookupByName('abbey road', { discogsToken: 't', fetchImpl: impl });
  assert.match(calls[0].url, /q=abbey\+road&type=release&format=Vinyl/);
});
