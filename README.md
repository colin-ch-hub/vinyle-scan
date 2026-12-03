# vinyle-scan

Scan the barcode on the back of a record sleeve with your phone, identify the
pressing and keep track of your vinyl collection.

- **Scan**: point the camera at the EAN/UPC barcode, or type the digits.
- **Identify**: looks the barcode up on [MusicBrainz](https://musicbrainz.org)
  (no account needed) and, if you add a token, on [Discogs](https://www.discogs.com).
  Vinyl pressings are listed before CDs and cassettes that share the barcode.
- **Collect**: add releases to your collection, grade their condition, add
  notes, search and sort.
- **Your data stays yours**: the collection lives in your browser's local
  storage. Export it as JSON (backup, move to another device) or CSV
  (spreadsheets).
- Installable as an app (PWA) and the interface works offline; lookups need a
  connection.

It is a static site with no build step and no backend.

## Run it locally

```bash
npm start
```

Then open <http://localhost:8000>. Browsers allow the camera only on `https://`
or `localhost`, so to try it on your phone, deploy it (below) or use an HTTPS
tunnel.

## Deploy to GitHub Pages

The workflow in `.github/workflows/pages.yml` runs the tests and publishes the
site on every push to `main`. Turn it on once in the repository's
**Settings → Pages → Build and deployment → Source: GitHub Actions**.

## Discogs (optional)

Discogs often knows more vinyl pressings than MusicBrainz. Create a personal
access token at <https://www.discogs.com/settings/developers> and paste it in
the app's **Settings** tab. It is stored only in your browser and sent only to
`api.discogs.com`.

## How scanning works

Chrome on Android has a built-in `BarcodeDetector`. Other browsers (Safari on
iPhone, Firefox, desktop) load the
[`barcode-detector`](https://github.com/Sec-ant/barcode-detector) ZXing
WebAssembly ponyfill from jsDelivr the first time the camera starts.

## Tests

```bash
npm test
```

Uses Node's built-in test runner (Node 20+); no dependencies to install.

## Layout

| Path | What |
| --- | --- |
| `index.html`, `css/style.css` | The page |
| `js/app.js` | UI wiring |
| `js/scanner.js` | Camera and barcode detection |
| `js/lookup.js` | MusicBrainz and Discogs search, result normalisation |
| `js/collection.js` | Collection storage, search, import/export, CSV |
| `js/barcode.js` | EAN/UPC validation |
| `sw.js`, `manifest.webmanifest`, `icons/` | Offline support and install |
