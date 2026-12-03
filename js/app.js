import { describeBarcode } from './barcode.js';
import { lookupBarcode, isVinyl } from './lookup.js';
import { Collection, CONDITIONS, toCsv } from './collection.js';
import { Scanner } from './scanner.js';

const $ = (sel) => document.querySelector(sel);
const TOKEN_KEY = 'vinyle-scan.discogs-token';

const collection = new Collection();
const state = { results: [], code: '' };

// ---------- tabs ----------
const tabs = ['scan', 'collection', 'settings'];
function showTab(name) {
  for (const t of tabs) {
    $(`#tab-${t}`).setAttribute('aria-selected', String(t === name));
    $(`#view-${t}`).hidden = t !== name;
  }
  if (name !== 'scan') stopCamera();
  if (name === 'collection') renderCollection();
}
tabs.forEach((t) => $(`#tab-${t}`).addEventListener('click', () => showTab(t)));

// ---------- feedback ----------
let toastTimer;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
}

function setStatus(message, isError = false) {
  const el = $('#status');
  el.textContent = message;
  el.classList.toggle('error', isError);
}

function beep() {
  navigator.vibrate?.(80);
  try {
    const ctx = new (globalThis.AudioContext || globalThis.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 1320;
    gain.gain.value = 0.08;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.09);
    osc.onended = () => ctx.close();
  } catch { /* audio is optional */ }
}

// ---------- cards ----------
function el(tag, props = {}, text) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildCard(record) {
  const node = $('#card-template').content.firstElementChild.cloneNode(true);
  const img = node.querySelector('.cover');
  // No artwork: swap the <img> for a plain record-shaped placeholder.
  const placeholder = () => img.replaceWith(el('div', { className: 'cover' }));
  if (record.coverUrl) {
    img.addEventListener('error', placeholder, { once: true });
    img.src = record.coverUrl;
  } else {
    placeholder();
  }
  node.querySelector('.title').textContent = record.title || 'Untitled';
  node.querySelector('.artist').textContent = record.artist || 'Unknown artist';
  node.querySelector('.meta').textContent = [
    record.year, record.country, record.label, record.catno,
  ].filter(Boolean).join(' · ');

  const actions = node.querySelector('.actions');
  if (record.format) actions.append(el('span', { className: `tag${isVinyl(record) ? ' vinyl' : ''}` }, record.format));
  if (record.url) {
    actions.append(el('a', { href: record.url, target: '_blank', rel: 'noopener', className: 'button' }, record.source));
  }
  return node;
}

// ---------- scan results ----------
function renderResults() {
  const list = $('#results');
  list.replaceChildren();
  for (const record of state.results) {
    const card = buildCard(record);
    const owned = collection.has(record.id);
    const btn = el('button', { className: owned ? '' : 'primary', disabled: owned }, owned ? 'In collection' : 'Add');
    btn.addEventListener('click', () => {
      if (collection.add({ ...record, barcode: record.barcode || state.code })) {
        toast(`Added “${record.title}”`);
        updateCount();
        renderResults();
      }
    });
    card.querySelector('.actions').prepend(btn);
    list.append(card);
  }
}

let lookupSeq = 0;
async function lookup(raw) {
  const { code, kind, valid } = describeBarcode(raw);
  if (!code) {
    setStatus('Enter the digits printed under the barcode.', true);
    return;
  }
  const seq = ++lookupSeq;
  state.code = code;
  state.results = [];
  renderResults();
  const warn = !kind ? ' (unusual length)' : !valid ? ' (check digit looks wrong)' : '';
  setStatus(`Looking up ${code}${warn}…`);

  try {
    const { results, errors } = await lookupBarcode(code, {
      discogsToken: localStorage.getItem(TOKEN_KEY) ?? '',
    });
    if (seq !== lookupSeq) return; // a newer scan replaced this one
    state.results = results;
    renderResults();
    const failed = errors.map((e) => `${e.source} failed (${e.message})`).join('; ');
    if (results.length) {
      const vinyl = results.filter(isVinyl).length;
      setStatus(`${results.length} release${results.length > 1 ? 's' : ''} for ${code}`
        + (vinyl ? `, ${vinyl} on vinyl` : '') + (failed ? `. ${failed}` : ''));
    } else if (failed) {
      setStatus(`No results: ${failed}. Check your connection and try again.`, true);
    } else {
      setStatus(`Nothing found for ${code}. Try typing the digits, or search Discogs by catalogue number.`, true);
    }
  } catch (err) {
    if (seq === lookupSeq) setStatus(`Lookup failed: ${err.message}`, true);
  }
}

$('#manual').addEventListener('submit', (e) => {
  e.preventDefault();
  lookup($('#manual-code').value);
});

// ---------- camera ----------
const scanner = new Scanner($('#video'), (code) => {
  beep();
  const cam = $('.camera');
  cam.classList.add('hit');
  setTimeout(() => cam.classList.remove('hit'), 600);
  $('#manual-code').value = code;
  lookup(code);
});

let torchOn = false;
async function startCamera() {
  const btn = $('#btn-camera');
  btn.disabled = true;
  setStatus('Starting camera…');
  try {
    await scanner.start();
    $('.camera').classList.add('live');
    btn.textContent = 'Stop camera';
    btn.classList.remove('primary');
    $('#btn-torch').hidden = !scanner.torchSupported;
    setStatus('Scanning…');
  } catch (err) {
    scanner.stop();
    const msg = err?.name === 'NotAllowedError'
      ? 'Camera permission was refused. Allow it in your browser settings, or type the barcode below.'
      : err?.name === 'NotFoundError'
        ? 'No camera found. Type the barcode below instead.'
        : `Could not start the camera: ${err?.message ?? err}`;
    setStatus(msg, true);
  } finally {
    btn.disabled = false;
  }
}

function stopCamera() {
  if (!scanner.running) return;
  scanner.stop();
  torchOn = false;
  $('.camera').classList.remove('live');
  $('#btn-camera').textContent = 'Start camera';
  $('#btn-camera').classList.add('primary');
  $('#btn-torch').hidden = true;
}

$('#btn-camera').addEventListener('click', () => (scanner.running ? stopCamera() : startCamera()));
$('#btn-torch').addEventListener('click', async () => {
  torchOn = !torchOn;
  try { await scanner.setTorch(torchOn); } catch { torchOn = false; }
});
document.addEventListener('visibilitychange', () => { if (document.hidden) stopCamera(); });

// ---------- collection ----------
function updateCount() {
  $('#count').textContent = String(collection.items.length);
}

function renderCollection() {
  const items = collection.query($('#search').value, $('#sort').value);
  $('#collection-empty').hidden = collection.items.length > 0;
  const list = $('#collection');
  list.replaceChildren();
  for (const item of items) {
    const card = buildCard(item);
    const extra = card.querySelector('.extra');

    const condition = el('select', { ariaLabel: 'Condition', title: 'Condition (Goldmine grade)' });
    for (const c of CONDITIONS) condition.append(el('option', { value: c }, c || 'Condition'));
    condition.value = item.condition ?? '';
    condition.addEventListener('change', () => collection.update(item.id, { condition: condition.value }));

    const notes = el('input', { value: item.notes ?? '', placeholder: 'Notes', ariaLabel: 'Notes' });
    notes.addEventListener('change', () => collection.update(item.id, { notes: notes.value }));
    extra.append(condition, notes);

    const remove = el('button', { className: 'danger' }, 'Remove');
    remove.addEventListener('click', () => {
      if (!confirm(`Remove “${item.title}” from your collection?`)) return;
      collection.remove(item.id);
      updateCount();
      renderCollection();
    });
    card.querySelector('.actions').prepend(remove);
    list.append(card);
  }
  if (collection.items.length && !items.length) {
    list.append(el('li', { className: 'muted' }, 'No record matches your search.'));
  }
}

$('#search').addEventListener('input', renderCollection);
$('#sort').addEventListener('change', renderCollection);

// ---------- settings ----------
$('#discogs-token').value = localStorage.getItem(TOKEN_KEY) ?? '';
$('#settings').addEventListener('submit', (e) => {
  e.preventDefault();
  const token = $('#discogs-token').value.trim();
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
  toast(token ? 'Discogs token saved' : 'Discogs token removed');
});

function download(name, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const stamp = () => new Date().toISOString().slice(0, 10);
$('#btn-export-json').addEventListener('click', () => download(`vinyle-scan-${stamp()}.json`, 'application/json', collection.toJSON()));
$('#btn-export-csv').addEventListener('click', () => download(`vinyle-scan-${stamp()}.csv`, 'text/csv', toCsv(collection.items)));
$('#import-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const added = collection.import(JSON.parse(await file.text()));
    updateCount();
    toast(`Imported ${added} record${added === 1 ? '' : 's'}`);
  } catch (err) {
    toast(`Import failed: ${err.message}`);
  }
});

// ---------- start ----------
updateCount();
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
