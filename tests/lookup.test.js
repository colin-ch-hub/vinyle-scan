import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMusicBrainz, normalizeDiscogs, lookupBarcode, isVinyl } from '../js/lookup.js';

const mbRelease = {
  id: 'b84ee12a-09ef-421b-82de-0441a926375b',
  title: 'Abbey Road',
  date: '2019-09-27',
  country: 'XE',
  barcode: '602508007159',
  'artist-credit': [{ name: 'The Beatles', joinphrase: '' }],
  'label-info': [{ 'catalog-number': '0602508007159', label: { name: 'Apple Records' } }],
  media: [{ format: '12" Vinyl', 'track-count': 17 }],
};

const discogsResult = {
  id: 14203433,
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
  assert.equal(r.year, '2019');
  assert.equal(r.label, 'Apple Records');
  assert.equal(r.format, '12" Vinyl');
  assert.ok(isVinyl(r));
  assert.match(r.coverUrl, /coverartarchive\.org\/release\/b84ee12a/);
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
  assert.equal(r.id, 'discogs:14203433');
  assert.equal(r.artist, 'The Beatles');
  assert.equal(r.title, 'Abbey Road');
  assert.equal(r.label, 'Apple Records, Universal');
  assert.equal(r.barcode, '602508007159');
  assert.equal(r.url, 'https://www.discogs.com/release/14203433-The-Beatles-Abbey-Road');
  assert.ok(isVinyl(r));
});

function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    for (const [match, body] of routes) {
      if (url.includes(match)) {
        if (body instanceof Error) throw body;
        return { ok: true, status: 200, json: async () => body };
      }
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { impl, calls };
}

test('lookupBarcode queries both barcode spellings on MusicBrainz and ranks vinyl first', async () => {
  const cd = { ...mbRelease, id: 'cd', media: [{ format: 'CD' }] };
  const { impl, calls } = fakeFetch([['musicbrainz.org', { releases: [cd, mbRelease] }]]);
  const { results, errors } = await lookupBarcode('602508007159', { fetchImpl: impl });
  assert.equal(calls.length, 1);
  assert.match(decodeURIComponent(calls[0].url), /barcode:602508007159 OR barcode:0602508007159/);
  assert.deepEqual(results.map((r) => r.sourceId), [mbRelease.id, 'cd']);
  assert.deepEqual(errors, []);
});

test('lookupBarcode uses Discogs when a token is set and survives one source failing', async () => {
  const { impl, calls } = fakeFetch([
    ['api.discogs.com', { results: [discogsResult] }],
    ['musicbrainz.org', new Error('offline')],
  ]);
  const { results, errors } = await lookupBarcode('602508007159', { discogsToken: 'abc', fetchImpl: impl });
  assert.equal(results.length, 1);
  assert.equal(results[0].source, 'Discogs');
  assert.deepEqual(errors, [{ source: 'MusicBrainz', message: 'offline' }]);
  const discogsCall = calls.find((c) => c.url.includes('discogs'));
  assert.equal(discogsCall.init.headers.Authorization, 'Discogs token=abc');
  assert.ok(!discogsCall.url.includes('abc'), 'token must not be in the URL');
});
