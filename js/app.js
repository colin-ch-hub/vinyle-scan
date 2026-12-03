import { describeBarcode } from './barcode.js';
import { lookupBarcode, lookupByName, titleKey } from './lookup.js';
import { openStore, findInGroup, normalizeGroupCode, normalizeName, LISTS } from './store.js';
import { Scanner } from './scanner.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import {
  PACKS_PER_DAY, CATALOG_VERSION, CATALOG_URL, RARITIES,
  indexCatalog, drawPack, parisDay,
  groupCollections, tradePossible, realRecordKeys, isHolo, scoreWithHolo,
} from './packs.js';
import { Market, euros, collectionStats } from './market.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const SESSION_KEY = 'vinyle-scan.session';
const TOKEN_KEY = 'vinyle-scan.discogs-token';
const config = { url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY };
const TITLES = { scan: 'Scanner', collection: 'Ma collection', wishlist: 'Mes envies', packs: 'Packs', friends: 'Potes', settings: 'Réglages' };

const state = {
  store: null,
  me: null,          // { id, name }
  members: [],
  items: [],         // every item of the group
  results: [],       // last lookup results
  lastBarcode: '',
  tab: 'scan',
  friendId: null,
  friendList: LISTS.wishlist,
  packs: [],         // every pack opened in the group
  catalog: null,     // indexed catalog, loaded on first visit to Packs
  catalogError: '',
  rarityFilter: -1,
  trades: [],        // every trade of the group
  tradesEnabled: false,
  cols: null,        // memoized collections (packs + trades)
  collectionMode: 'records',
};

const market = new Market({
  getToken: () => localStorage.getItem(TOKEN_KEY) ?? '',
  onUpdate: () => scheduleStats(),
});

// ---------- small helpers ----------
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node[k] = v;
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

function icon(id) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#i-${id}`);
  svg.append(use);
  return svg;
}

const hash = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const memberName = (id) => state.members.find((m) => m.id === id)?.name ?? '?';
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
const mine = (list) => state.items.filter((i) => i.member_id === state.me.id && i.list === list);
const listOf = (memberId, list) => state.items.filter((i) => i.member_id === memberId && i.list === list);
const names = (entries) => entries.map((e) => memberName(e.memberId)).join(', ');

function avatar(member, big = false) {
  const name = member?.name ?? '?';
  return el('span', { class: `avatar c${hash(member?.id ?? name) % 6}${big ? ' big' : ''}`, textContent: name[0]?.toUpperCase() ?? '?' });
}

let toastTimer;
function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.hidden = false;
  t.style.animation = 'none';
  void t.offsetWidth;
  t.style.animation = '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2400);
}

function setStatus(message, isError = false, target = '#status') {
  const s = $(target);
  s.textContent = message;
  s.classList.toggle('error', isError);
}

function haptic(ms = 10) { navigator.vibrate?.(ms); }

function beep() {
  haptic(60);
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
  } catch { /* le son est optionnel */ }
}

/** Lookup results and database rows use different field names. */
const view = (r) => ({
  title: r.title, artist: r.artist, year: r.year, country: r.country, label: r.label,
  catno: r.catno, format: r.format, coverUrl: r.coverUrl ?? r.cover_url, url: r.url, source: r.source,
  barcode: r.barcode,
});

const safeUrl = (u) => (u && /^https:\/\//.test(u) ? u : '');

/** Cover art, or a record-shaped placeholder tinted from the title. */
function art(record) {
  const v = view(record);
  const box = el('div', { class: 'art' });
  const placeholder = () => {
    box.querySelector('img')?.remove();
    box.classList.add('placeholder');
    box.style.setProperty('--ph', `hsl(${hash(`${v.artist}${v.title}`) % 360} 70% 58%)`);
  };
  const src = safeUrl(v.coverUrl);
  if (src) {
    const img = el('img', { alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', placeholder, { once: true });
    img.src = src;
    box.append(img);
  } else {
    placeholder();
  }
  return box;
}

function actionButton(label, cls, onClick) {
  const b = el('button', { class: `btn block ${cls}`, textContent: label });
  b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      if ((await onClick(b)) === false) b.disabled = false;
    } catch (err) {
      toast(err.message);
      b.disabled = false;
    }
  });
  return b;
}

/** Two-step destructive button: first tap arms it, second tap confirms. */
function confirmButton(label, confirmLabel, onConfirm) {
  let armed = false;
  return actionButton(label, 'danger', async (b) => {
    if (!armed) {
      armed = true;
      b.textContent = confirmLabel;
      b.classList.add('primary');
      b.style.background = 'var(--danger)';
      b.style.color = '#fff';
      haptic(20);
      return false;
    }
    await onConfirm();
  });
}

// ---------- history (Android back button, swipe back) ----------
// Each overlay (sheet, friend profile) pushes a history entry so the system
// back gesture closes it instead of leaving the app.
const overlays = [];
function pushOverlay(close) {
  overlays.push(close);
  history.pushState({ overlay: overlays.length }, '');
}
function popOverlay() {
  if (overlays.length) history.back();
}
let ignorePops = 0;
window.addEventListener('popstate', () => {
  if (ignorePops) { ignorePops--; return; }
  const close = overlays.pop();
  if (close) close();
});

// ---------- bottom sheet ----------
let sheetOpen = false;
function openSheet(record, actions = [], who = '') {
  const v = view(record);
  $('.sheet-cover').replaceChildren(art(record));
  $('#sheet-title').textContent = v.title || 'Sans titre';
  $('#sheet-artist').textContent = v.artist || 'Artiste inconnu';
  const rows = [['Année', v.year], ['Pays', v.country], ['Label', v.label], ['Réf.', v.catno], ['Format', v.format], ['Code-barres', v.barcode]]
    .filter(([, val]) => val);
  $('#sheet-meta').replaceChildren(...rows.flatMap(([k, val]) => [el('dt', { textContent: k }), el('dd', { textContent: val })]));
  $('#sheet-meta').hidden = rows.length === 0;
  $('#sheet-who').textContent = who;
  const link = safeUrl(v.url);
  $('#sheet-actions').replaceChildren(...actions,
    link ? el('a', { class: 'btn block plain', href: link, target: '_blank', rel: 'noopener', textContent: `Voir sur ${v.source || 'le web'}` }) : null);
  const sheet = $('#sheet');
  sheet.classList.remove('closing');
  sheet.hidden = false;
  $('.sheet-panel').scrollTop = 0;
  $('.sheet-panel').style.transform = '';
  if (!sheetOpen) {
    sheetOpen = true;
    pushOverlay(hideSheet);
  }
  haptic();
}

function hideSheet() {
  if (!sheetOpen) return;
  sheetOpen = false;
  const sheet = $('#sheet');
  sheet.classList.add('closing');
  setTimeout(() => { if (!sheetOpen) sheet.hidden = true; }, 220);
}

const closeSheet = () => { if (sheetOpen) popOverlay(); };
$$('#sheet [data-close]').forEach((n) => n.addEventListener('click', closeSheet));

// Swipe the sheet down to close it.
(() => {
  const panel = $('.sheet-panel');
  let startY = null;
  let dy = 0;
  panel.addEventListener('touchstart', (e) => {
    startY = panel.scrollTop <= 0 ? e.touches[0].clientY : null;
    dy = 0;
  }, { passive: true });
  panel.addEventListener('touchmove', (e) => {
    if (startY === null) return;
    dy = Math.max(0, e.touches[0].clientY - startY);
    panel.style.transition = 'none';
    panel.style.transform = `translateY(${dy}px)`;
  }, { passive: true });
  panel.addEventListener('touchend', () => {
    if (startY === null) return;
    panel.style.transition = 'transform .2s';
    if (dy > 110) closeSheet();
    else panel.style.transform = '';
    startY = null;
  });
})();

// ---------- data ----------
async function refresh() {
  const [members, items, packs, trades] = await Promise.all([
    state.store.listMembers(), state.store.listItems(),
    state.store.listPacks().catch(() => null), // packs table may not exist yet
    state.store.listTrades().catch(() => null), // nor the trades table
  ]);
  state.members = members;
  state.items = items;
  if (packs) { state.packs = packs; state.packsLoaded = true; }
  if (trades) { state.trades = trades; state.tradesEnabled = true; }
  state.cols = null;
  renderAll();
  notifyTrades();
}

async function safeRefresh() {
  try {
    await refresh();
  } catch (err) {
    toast(err.message);
  }
}

// ---------- login ----------
function saveSession() {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ groupCode: state.store.groupCode, me: state.me }));
}

function showLogin(step = 'group') {
  stopCamera();
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#form-group').hidden = step !== 'group';
  $('#pick-member').hidden = step !== 'member';
  setStatus('', false, '#login-status');
}

async function enterGroup(code) {
  state.store = openStore(code, config);
  setStatus('Connexion…', false, '#login-status');
  const members = await state.store.listMembers();
  state.members = members;
  $('#member-buttons').replaceChildren(...members.map((m) =>
    el('button', { type: 'button', onclick: () => login(m) }, avatar(m, true), el('span', { textContent: m.name }))));
  $('#group-info').textContent = members.length
    ? `« ${code} » · ${plural(members.length, 'membre')}. Qui es-tu ?`
    : `Nouveau groupe « ${code} ». Tu es le premier : partage ce code à tes potes.`;
  showLogin('member');
}

function login(member) {
  haptic();
  state.me = { id: member.id, name: member.name };
  saveSession();
  startApp();
}

$('#form-group').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = normalizeGroupCode($('#group-code').value);
  if (code.length < 4) {
    setStatus('Le code doit faire au moins 4 caractères.', true, '#login-status');
    return;
  }
  $('#group-code').blur();
  try {
    await enterGroup(code);
  } catch (err) {
    setStatus(err.message, true, '#login-status');
  }
});

$('#form-member').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = normalizeName($('#member-name').value);
  if (!name) return;
  $('#member-name').blur();
  try {
    login(await state.store.addMember(name));
  } catch (err) {
    setStatus(err.message, true, '#login-status');
  }
});

$('#btn-other-group').addEventListener('click', () => showLogin('group'));

// ---------- navigation ----------
function updateNavbar() {
  const inFriend = state.tab === 'friends' && state.friendId;
  $('#btn-back').hidden = !inFriend;
  $('#nav-title').textContent = inFriend ? memberName(state.friendId) : TITLES[state.tab];
  $('.navbar').classList.toggle('scrolled', window.scrollY > 36);
}
window.addEventListener('scroll', updateNavbar, { passive: true });

function showTab(name) {
  if (name === state.tab && name === 'friends' && state.friendId) { popOverlay(); return; }
  if (name === state.tab) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  if (overlays.length) {
    const n = overlays.length;
    while (overlays.length) overlays.pop()();
    ignorePops = 1;
    history.go(-n);
  }
  state.tab = name;
  $$('.tabbar [data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  $$('[data-view]').forEach((v) => { v.hidden = v.dataset.view !== name; });
  if (name !== 'scan') stopCamera();
  if (name === 'friends') state.friendId = null;
  if (name === 'packs' || name === 'friends') loadCatalog();
  haptic(5);
  window.scrollTo(0, 0);
  renderAll();
  if (name !== 'scan') safeRefresh();
}
$$('.tabbar [data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
$('#btn-me').addEventListener('click', () => showTab('settings'));
$('#btn-back').addEventListener('click', popOverlay);

function startApp() {
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#local-banner').hidden = state.store.isShared;
  document.body.classList.toggle('local', !state.store.isShared);
  const me = avatar({ id: state.me.id, name: state.me.name });
  $('#btn-me').className = me.className;
  $('#btn-me').textContent = me.textContent;
  $('#settings-name').textContent = state.me.name;
  $('#settings-group').textContent = state.store.groupCode;
  state.tab = null;
  showTab('scan');
  safeRefresh();
  setTimeout(loadCatalog, 1500); // for the holo bonus when scanning
}

// ---------- scan & search ----------
$$('#input-mode [data-mode]').forEach((b) => b.addEventListener('click', () => {
  const mode = b.dataset.mode;
  $$('#input-mode [data-mode]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
  $('#form-barcode').hidden = mode !== 'barcode';
  $('#form-search').hidden = mode !== 'name';
  (mode === 'name' ? $('#search-text') : $('#barcode')).focus();
}));

function renderAlert() {
  const box = $('#alert');
  if (!state.results.length && !state.lastBarcode) { box.hidden = true; return; }
  const { owners, wishers } = findInGroup(state.results, state.items, { barcode: state.lastBarcode });
  if (!state.results.length && !owners.length && !wishers.length) { box.hidden = true; return; }
  const others = owners.filter((o) => o.memberId !== state.me.id);
  const meOwner = owners.some((o) => o.memberId === state.me.id);
  const otherWishers = wishers.filter((w) => w.memberId !== state.me.id);

  const lines = [];
  if (others.length) {
    lines.push(el('p', { class: 'big', textContent: `Déjà chez ${names(others)}` }));
    for (const o of others) {
      const ed = [o.item.year, o.item.label].filter(Boolean).join(', ');
      lines.push(el('p', { class: 'sub', textContent:
        `${memberName(o.memberId)} : ${o.sameEdition ? 'la même édition' : `une autre édition${ed ? ` (${ed})` : ''}`}` }));
    }
  } else {
    lines.push(el('p', { class: 'big', textContent: 'Personne ne l\'a dans le groupe' }));
  }
  if (meOwner) lines.push(el('p', { class: 'sub', textContent: 'Tu l\'as déjà dans ta collection.' }));
  if (otherWishers.length) lines.push(el('p', { class: 'sub', textContent: `🎁 Dans les envies de ${names(otherWishers)}` }));

  box.className = `alert ${others.length ? 'owned' : 'free'}`;
  box.replaceChildren(el('span', { class: 'alert-icon', textContent: others.length ? '✋' : '✓' }), el('div', {}, ...lines));
  box.hidden = false;
}

function mineMatch(record) {
  const hit = (list) => mine(list).some((i) => i.source === record.source && i.source_id === record.sourceId);
  return { inCollection: hit(LISTS.collection), inWishlist: hit(LISTS.wishlist) };
}

function openResult(record) {
  const { inCollection, inWishlist } = mineMatch(record);
  const card = catalogCardFor(record);
  const hasCard = card && ownedBy(state.me.id).has(card.id);
  const add = (listName, label, cls) => actionButton(label, cls, async () => {
    const rec = { ...record, barcode: record.barcode || state.lastBarcode };
    await state.store.addItem(state.me.id, listName, rec);
    haptic(30);
    if (listName === LISTS.collection && hasCard) {
      haptic([30, 40, 80]);
      toast(`✨ Ta carte « ${card.t} » devient holo : points ×2 !`);
    } else {
      toast(listName === LISTS.collection ? 'Ajouté à ta collection' : 'Ajouté à tes envies');
    }
    closeSheet();
    await refresh();
  });
  const actions = [];
  if (inCollection) actions.push(el('p', { class: 'hint center', textContent: '✓ Déjà dans ta collection' }));
  else if (inWishlist) actions.push(add(LISTS.collection, 'Je l\'ai : ajouter à ma collection', 'primary'),
    el('p', { class: 'hint center', textContent: '✓ Déjà dans tes envies' }));
  else actions.push(add(LISTS.collection, 'Ajouter à ma collection', 'primary'), add(LISTS.wishlist, 'Ajouter à mes envies', ''));
  const bonus = !card ? '' : `🎴 C'est une carte ${RARITIES[card.r].label} du jeu de packs. ${hasCard
    ? (inCollection ? 'Ta carte est holo ✨' : 'Tu l\'as déjà : ajoute ce vinyle à ta collection et elle devient holo ✨ (points ×2).')
    : 'Si tu tires sa carte un jour, elle sera holo ✨.'}`;
  openSheet(record, actions, bonus);
  attachPrice({ source: record.source, source_id: record.sourceId, barcode: record.barcode || state.lastBarcode });
}

function renderResults() {
  $('#results').replaceChildren(...state.results.map((record, i) => {
    const v = view(record);
    const { inCollection, inWishlist } = mineMatch(record);
    const li = el('li', { class: 'row-card', onclick: () => openResult(record) },
      art(record),
      el('div', { class: 'txt' },
        el('div', { class: 't', textContent: v.title || 'Sans titre' }),
        el('div', { class: 'a', textContent: v.artist || 'Artiste inconnu' }),
        el('div', { class: 'm', textContent: [v.year, v.country, v.label, v.format].filter(Boolean).join(' · ') }),
        inCollection || inWishlist ? el('div', { class: 'owned-mark', textContent: inCollection ? '✓ Dans ma collection' : '♥ Dans mes envies' }) : null),
      el('span', { class: 'go' }, icon('chevron')));
    li.style.animationDelay = `${Math.min(i, 8) * 30}ms`;
    return li;
  }));
}

let lookupSeq = 0;
async function runLookup(kind, input) {
  const seq = ++lookupSeq;
  state.results = [];
  state.lastBarcode = kind === 'barcode' ? input : '';
  renderResults();
  renderAlert(); // instant answer from the barcode alone
  setStatus(kind === 'barcode' ? `Recherche du ${input}…` : `Recherche de « ${input} »…`);
  const opts = { discogsToken: localStorage.getItem(TOKEN_KEY) ?? '' };
  try {
    const [{ results, onlyOtherFormats, errors }] = await Promise.all([
      kind === 'barcode' ? lookupBarcode(input, opts) : lookupByName(input, opts),
      safeRefresh(), // latest collections of the group for the alert
    ]);
    if (seq !== lookupSeq) return;
    state.results = results;
    renderResults();
    renderAlert();
    if (results.length) {
      stopCamera();
      ($('#alert').hidden ? $('#status') : $('#alert')).scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    const failed = errors.map((e) => `${e.source} : ${e.message}`).join(' ; ');
    if (results.length) {
      setStatus((results.length > 1 ? `${results.length} éditions : touche la tienne.` : 'Touche le disque pour l\'ajouter.')
        + (onlyOtherFormats ? ' Aucune édition vinyle, voici les autres formats.' : ''));
      if (results.length === 1) openResult(results[0]);
    } else if (failed && errors.length === (opts.discogsToken ? 2 : 1)) {
      setStatus(`Recherche impossible (${failed}).`, true);
    } else {
      setStatus(kind === 'barcode'
        ? 'Disque introuvable avec ce code. Essaie « Artiste, titre ».'
        : 'Rien trouvé. Essaie avec moins de mots, ou juste l\'artiste.', true);
    }
  } catch (err) {
    if (seq === lookupSeq) setStatus(`Recherche impossible : ${err.message}`, true);
  }
}

$('#form-barcode').addEventListener('submit', (e) => {
  e.preventDefault();
  const { code, kind, valid } = describeBarcode($('#barcode').value);
  if (!code) { setStatus('Tape les chiffres sous le code-barres.', true); return; }
  if (!kind || !valid) toast('Code-barres incomplet ? Je cherche quand même.');
  $('#barcode').blur();
  runLookup('barcode', code);
});

$('#form-search').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('#search-text').value.trim();
  if (text.length < 2) return;
  $('#search-text').blur();
  runLookup('name', text);
});

// ---------- camera ----------
const scanner = new Scanner($('#video'), (raw) => {
  const { code } = describeBarcode(raw);
  beep();
  const cam = $('#camera');
  cam.classList.add('hit');
  setTimeout(() => cam.classList.remove('hit'), 700);
  $('#barcode').value = code;
  runLookup('barcode', code);
});

let torchOn = false;
async function startCamera() {
  const btn = $('#btn-camera');
  btn.disabled = true;
  setStatus('Ouverture de la caméra…');
  try {
    await scanner.start();
    $('#camera').classList.add('live');
    $('#btn-torch').hidden = !scanner.torchSupported;
    setStatus('Vise le code-barres au dos de la pochette.');
  } catch (err) {
    scanner.stop();
    setStatus(err?.name === 'NotAllowedError'
      ? 'Accès à la caméra refusé. Autorise-le dans les réglages du navigateur, ou tape le code-barres.'
      : err?.name === 'NotFoundError'
        ? 'Pas de caméra trouvée. Tape le code-barres à la place.'
        : `Impossible d'ouvrir la caméra : ${err?.message ?? err}`, true);
  } finally {
    btn.disabled = false;
  }
}

function stopCamera() {
  if (!scanner.running) return;
  scanner.stop();
  torchOn = false;
  $('#btn-torch').classList.remove('on');
  $('#camera').classList.remove('live');
}

$('#btn-camera').addEventListener('click', () => { haptic(); startCamera(); });
$('#btn-stop').addEventListener('click', () => { stopCamera(); setStatus(''); });
$('#btn-torch').addEventListener('click', async () => {
  torchOn = !torchOn;
  try { await scanner.setTorch(torchOn); } catch { torchOn = false; }
  $('#btn-torch').classList.toggle('on', torchOn);
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopCamera();
  else if (state.me) safeRefresh();
});

// ---------- cover grids ----------
function tile(item, onOpen, flag = '') {
  const cover = art(item);
  if (flag) cover.append(el('span', { class: 'flag', textContent: flag }));
  return el('li', {}, el('button', { class: 'tile', onclick: onOpen },
    cover,
    el('div', { class: 't', textContent: item.title || 'Sans titre' }),
    el('div', { class: 'a', textContent: item.artist || '' })));
}

function sortItems(items, sort) {
  if (sort !== 'artist') return items; // already newest first
  const cmp = (a, b) => (a ?? '').localeCompare(b ?? '', 'fr', { sensitivity: 'base' });
  return items.slice().sort((a, b) => cmp(a.artist, b.artist) || cmp(a.year, b.year) || cmp(a.title, b.title));
}

function ownersOf(item, exceptId) {
  const { owners } = findInGroup([{ albumKey: item.album_key, titleKey: item.title_key, barcode: item.barcode,
    source: item.source, sourceId: item.source_id }], state.items);
  return owners.filter((o) => o.memberId !== exceptId);
}

function renderCollection() {
  const needle = $('#filter-collection').value.trim().toLowerCase();
  const all = mine(LISTS.collection);
  const items = sortItems(all, $('#sort-collection').value)
    .filter((i) => !needle || [i.artist, i.title, i.label, i.year].some((f) => (f ?? '').toLowerCase().includes(needle)));
  $('[data-view="collection"] .empty').hidden = all.length > 0;
  $('[data-view="collection"] .toolbar').hidden = all.length === 0;
  const owned = ownedBy(state.me.id);
  $('#list-collection').replaceChildren(...items.map((item) => {
    const card = catalogCardFor(item);
    const holo = card && owned.has(card.id);
    return tile(item, () => {
      openSheet(item, [
        confirmButton('Retirer de ma collection', 'Confirmer : retirer', async () => {
          await state.store.removeItem(item.id);
          closeSheet();
          toast('Retiré de ta collection');
          await refresh();
        }),
      ], holo ? `✨ Sa carte ${RARITIES[card.r].label} est holo dans tes packs.` : '');
      attachPrice(item);
    }, holo ? '✦ Holo' : '');
  }));
  renderStats();
}

$$('#collection-mode [data-mode]').forEach((b) => b.addEventListener('click', () => {
  state.collectionMode = b.dataset.mode;
  haptic(5);
  renderCollection();
}));

// ---------- market price ----------
function attachPrice(item) {
  if (!market.canLookUp(item)) return;
  const dd = el('dd', { textContent: 'Recherche…' });
  $('#sheet-meta').append(el('dt', { textContent: 'Prix Discogs' }), dd);
  $('#sheet-meta').hidden = false;
  const show = (info) => {
    dd.textContent = info === undefined ? 'Indisponible pour le moment'
      : info === null ? 'Pas trouvé sur Discogs'
        : info.price == null ? 'Aucun exemplaire en vente'
          : `dès ${euros(info.price)} · ${info.forSale} en vente`;
  };
  const cached = market.cached(item);
  if (cached !== undefined) show(cached);
  else market.lookUp(item).then(show);
}

// ---------- stats ----------
let statsTimer;
function scheduleStats() {
  clearTimeout(statsTimer);
  statsTimer = setTimeout(() => { if (state.tab === 'collection' && state.collectionMode === 'stats') renderStats(); }, 300);
}

function bars(entries, total, fmt = (n) => n) {
  const max = Math.max(1, ...entries.map(([, n]) => n));
  return el('ul', { class: 'bars' }, ...entries.map(([label, n]) => {
    const bar = el('i');
    bar.style.width = `${Math.max(3, (n / max) * 100)}%`;
    return el('li', { title: `${label} : ${n} sur ${total}` },
      el('span', { class: 'bl', textContent: label }),
      el('span', { class: 'bt' }, bar),
      el('span', { class: 'bv', textContent: fmt(n) }));
  }));
}

function statBlock(title, ...content) {
  return el('div', { class: 'stat-block' }, el('h2', { class: 'section-title', textContent: title }), ...content);
}

function renderStats() {
  const statsMode = state.collectionMode === 'stats';
  $$('#collection-mode [data-mode]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === state.collectionMode)));
  $('#collection-records').hidden = statsMode;
  $('#collection-stats').hidden = !statsMode;
  if (!statsMode) return;
  const items = mine(LISTS.collection);
  const box = $('#collection-stats');
  if (!items.length) {
    box.replaceChildren(el('p', { class: 'hint center', textContent: 'Scanne quelques disques pour voir tes stats.' }));
    return;
  }
  // Look up prices in the background (spaced out, cached a week).
  const todo = items.filter((i) => market.canLookUp(i) && market.cached(i) === undefined);
  todo.forEach((i) => market.lookUp(i));
  const st = collectionStats(items, (i) => market.cached(i));
  const lookable = items.filter((i) => market.canLookUp(i)).length;
  const others = state.items.filter((i) => i.member_id !== state.me.id && i.list === LISTS.collection);
  const unique = items.filter((i) => !others.some((o) => (o.album_key && o.album_key === i.album_key) || (o.title_key && o.title_key === i.title_key))).length;
  const holos = [...ownedBy(state.me.id).values()].filter((e) => isHolo(e.card, holoKeys(state.me.id))).length;

  const hero = el('div', { class: 'group-list stat-hero' },
    el('div', { class: 'stat-tile' }, el('strong', { textContent: items.length }), el('span', { textContent: items.length > 1 ? 'vinyles' : 'vinyle' })),
    el('div', { class: 'stat-tile' }, el('strong', { textContent: st.priced ? `≈ ${euros(Math.round(st.value))}` : '—' }), el('span', { textContent: 'valeur estimée' })),
    el('div', { class: 'stat-tile' }, el('strong', { textContent: unique }), el('span', { textContent: 'que toi seul as' })),
    el('div', { class: 'stat-tile' }, el('strong', { textContent: holos }), el('span', { textContent: holos > 1 ? 'cartes holo ✦' : 'carte holo ✦' })));
  const note = el('p', { class: 'hint small', textContent: todo.length
    ? `Estimation en cours… ${st.priced} / ${lookable} disques chiffrés.`
    : `Prix le plus bas sur le marché Discogs, pour ${st.priced} disque${st.priced > 1 ? 's' : ''} sur ${items.length}.${
      lookable < items.length ? ' Ajoute ton jeton Discogs (Réglages) pour chiffrer les autres.' : ''}` });

  const blocks = [hero, note];
  if (st.top.length) {
    blocks.push(statBlock('Les plus chers', el('ul', { class: 'group-list' }, ...st.top.map(({ item, info }) =>
      el('li', {}, el('button', { class: 'friend-row', onclick: () => { openSheet(item); attachPrice(item); } },
        art(item), el('span', { class: 'who' }, el('div', { class: 'name', textContent: item.title }), el('div', { class: 'counts', textContent: item.artist })),
        el('span', { class: 'pts', textContent: `dès ${euros(info.price)}` })))))));
  }
  if (st.genres.length) blocks.push(statBlock('Genres', bars(st.genres.slice(0, 8), items.length)));
  if (st.decades.length) blocks.push(statBlock('Décennies', bars(st.decades, items.length)));
  if (st.artists.length) blocks.push(statBlock('Artistes les plus présents', bars(st.artists, items.length)));
  if (st.labels.length) blocks.push(statBlock('Labels', bars(st.labels, items.length)));
  if (st.coveted) {
    const { item, info } = st.coveted;
    blocks.push(statBlock('Ton disque le plus convoité', el('ul', { class: 'group-list' }, el('li', {},
      el('button', { class: 'friend-row', onclick: () => { openSheet(item); attachPrice(item); } }, art(item),
        el('span', { class: 'who' }, el('div', { class: 'name', textContent: item.title }),
          el('div', { class: 'counts', textContent: `${info.want.toLocaleString('fr')} personnes le cherchent sur Discogs, ${info.have.toLocaleString('fr')} l'ont` })))))));
  }
  box.replaceChildren(...blocks);
}

function renderWishlist() {
  const items = mine(LISTS.wishlist);
  $('[data-view="wishlist"] .empty').hidden = items.length > 0;
  $('#list-wishlist').replaceChildren(...items.map((item) => tile(item, () => openSheet(item, [
    actionButton('Reçu ! Passer dans ma collection', 'primary', async () => {
      await state.store.moveToCollection(item.id);
      haptic(30);
      closeSheet();
      toast('🎉 Dans ta collection');
      await refresh();
    }),
    confirmButton('Retirer de mes envies', 'Confirmer : retirer', async () => {
      await state.store.removeItem(item.id);
      closeSheet();
      await refresh();
    }),
  ]))));
}

$('#filter-collection').addEventListener('input', renderCollection);
$('#sort-collection').addEventListener('change', renderCollection);

// ---------- friends ----------
function openFriend(id) {
  state.friendId = id;
  state.friendList = LISTS.wishlist;
  pushOverlay(() => {
    state.friendId = null;
    renderFriends();
    window.scrollTo(0, 0);
  });
  haptic();
  renderFriends();
  window.scrollTo(0, 0);
}

function renderFriends() {
  const inDetail = Boolean(state.friendId);
  $('#friends-index').hidden = inDetail;
  $('#friend-detail').hidden = !inDetail;
  updateNavbar();
  if (inDetail) { renderFriend(); return; }

  const friends = state.members.filter((m) => m.id !== state.me.id);
  $('#share-code').textContent = `Code du groupe : « ${state.store.groupCode} ». Partage-le à tes potes pour qu'ils te rejoignent.`;
  $('#list-friends').hidden = friends.length === 0;
  $('#list-friends').replaceChildren(...friends.map((f) => el('li', {},
    el('button', { class: 'friend-row', onclick: () => openFriend(f.id) },
      avatar(f),
      el('span', { class: 'who' },
        el('div', { class: 'name', textContent: f.name }),
        el('div', { class: 'counts', textContent:
          `${plural(listOf(f.id, LISTS.wishlist).length, 'envie')} · ${plural(listOf(f.id, LISTS.collection).length, 'disque')}` })),
      el('span', { class: 'go' }, icon('chevron'))))));
}

function renderFriend() {
  const id = state.friendId;
  const friend = state.members.find((m) => m.id === id);
  $('#friend-avatar').replaceWith(Object.assign(avatar(friend, true), { id: 'friend-avatar' }));
  $('#friend-name').textContent = memberName(id);
  $('#friend-count-wishlist').textContent = listOf(id, LISTS.wishlist).length;
  $('#friend-count-collection').textContent = listOf(id, LISTS.collection).length;
$$('[data-friend-list]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.friendList === state.friendList)));
  $('#friend-count-packs').textContent = state.catalog ? ownedBy(id).size : '';
  if (state.friendList === 'packs') { renderFriendPacks(id); return; }
  $('#list-friend').classList.toggle('cards-grid', false);
  const items = listOf(id, state.friendList);
  $('#friend-empty').textContent = items.length ? '' : state.friendList === LISTS.wishlist
    ? `${memberName(id)} n'a pas encore de liste d'envies.` : `${memberName(id)} n'a pas encore scanné de disque.`;
  $('#list-friend').replaceChildren(...sortItems(items, state.friendList === LISTS.collection ? 'artist' : 'added').map((item) => {
    const others = item.list === LISTS.wishlist ? ownersOf(item, id) : [];
    const iHaveIt = item.list === LISTS.collection && ownersOf(item, id).some((o) => o.memberId === state.me.id);
    const who = item.list === LISTS.wishlist
      ? (others.length ? `Déjà chez ${names(others)} : un prêt plutôt qu'un cadeau ?` : 'Personne ne l\'a dans le groupe : bonne idée cadeau !')
      : (iHaveIt ? 'Tu l\'as aussi.' : '');
    return tile(item, () => { openSheet(item, [], who); attachPrice(item); }, others.length ? `Chez ${names(others)}` : (iHaveIt ? 'Toi aussi' : ''));
  }));
}

function renderFriendPacks(id) {
  const list = $('#list-friend');
  list.classList.toggle('cards-grid', true);
  if (!state.catalog) {
    $('#friend-empty').textContent = state.catalogError || 'Chargement…';
    list.replaceChildren();
    return;
  }
  const theirs = ownedBy(id);
  const mineOwned = ownedBy(state.me.id);
  const keys = holoKeys(id);
  const common = [...theirs.keys()].filter((k) => mineOwned.has(k)).length;
  $('#friend-empty').textContent = theirs.size
    ? `Vous en avez ${common} en commun.${state.tradesEnabled ? ' Touche une carte pour proposer un échange.' : ''}`
    : `${memberName(id)} n'a pas encore ouvert de pack.`;
  list.replaceChildren(...[...theirs.values()].sort((a, b) => b.card.r - a.card.r || b.firstAt.localeCompare(a.firstAt))
    .map((e) => el('li', {}, vcard(e.card, { count: e.count, holo: isHolo(e.card, keys), onclick: () => {
      const actions = [];
      if (state.tradesEnabled) {
        actions.push(actionButton('Proposer un échange', 'primary', () => { openTradePicker(id, e.card); return false; }));
      }
      openCardSheet(e.card, 1, mineOwned.has(e.card.id) ? 'Tu l\'as aussi.' : 'Tu ne l\'as pas encore.', actions);
    } }))));
}

$$('[data-friend-list]').forEach((b) => b.addEventListener('click', () => {
  state.friendList = b.dataset.friendList;
  haptic(5);
  renderFriend();
}));

// ---------- packs ----------
let catalogPromise;
function loadCatalog() {
  catalogPromise ??= fetch(CATALOG_URL)
    .then((res) => {
      if (!res.ok) throw new Error(res.status === 404 ? 'Le catalogue de disques n\'est pas encore publié.' : `Erreur ${res.status}`);
      return res.json();
    })
    .then((data) => {
      state.catalog = indexCatalog(data);
      state.cols = null;
      renderAll();
    })
    .catch((err) => {
      catalogPromise = undefined;
      state.catalogError = err.message;
      renderAll();
    });
  return catalogPromise;
}

const myPacks = () => state.packs.filter((p) => p.member_id === state.me.id);

/** Everyone's cards from packs and accepted trades (memoized). */
function cols() {
  if (!state.catalog) return null;
  state.cols ??= groupCollections(state.packs, state.tradesEnabled ? state.trades : [], state.catalog);
  return state.cols;
}
const ownedBy = (id) => cols()?.byMember.get(id) ?? new Map();
const holoKeys = (id) => realRecordKeys(listOf(id, LISTS.collection));

/** The pack card of a real record (same Discogs master, or same artist + title). */
function catalogCardFor(rec) {
  const cat = state.catalog;
  if (!cat) return null;
  const m = /^dgm:(\d+)$/.exec(rec.albumKey ?? rec.album_key ?? '');
  if (m && cat.byId.has(`m${m[1]}`)) return cat.byId.get(`m${m[1]}`);
  cat.byTitle ??= new Map(cat.cards.map((c) => [titleKey(c.a, c.t), c]));
  return cat.byTitle.get(rec.titleKey ?? rec.title_key) ?? null;
}

/** A pack card as a record that can go in a wishlist. */
function cardRecord(card) {
  return { source: 'Discogs', sourceId: `master-${card.id.slice(1)}`, albumKey: `dgm:${card.id.slice(1)}`,
    titleKey: titleKey(card.a, card.t), barcode: '', title: card.t, artist: card.a, year: card.y ? String(card.y) : '',
    country: '', label: '', catno: '', format: 'Vinyle', coverUrl: card.c, url: `https://www.discogs.com/master/${card.id.slice(1)}` };
}

function wishButton(card) {
  const sameAlbum = (i) => i.member_id === state.me.id
    && (i.album_key === `dgm:${card.id.slice(1)}` || i.title_key === titleKey(card.a, card.t));
  const existing = state.items.filter(sameAlbum);
  if (existing.some((i) => i.list === LISTS.collection)) return el('p', { class: 'hint center', textContent: '✓ Tu as ce vinyle en vrai : carte holo ✨' });
  if (existing.length) return el('p', { class: 'hint center', textContent: '♥ Déjà dans tes envies' });
  return actionButton('♥ Ajouter le vinyle à mes envies', '', async () => {
    await state.store.addItem(state.me.id, LISTS.wishlist, cardRecord(card));
    haptic(30);
    toast('Ajouté à tes envies');
    closeSheet();
    await refresh();
  });
}
const packsToday = () => myPacks().filter((p) => p.day === parisDay()).length;
function packsLeft() { return Math.max(0, PACKS_PER_DAY - packsToday()); }

function untilMidnightParis() {
  const now = new Date();
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((x) => [x.type, x.value]));
  const mins = 24 * 60 - (Number(parts.hour) * 60 + Number(parts.minute));
  return mins >= 60 ? `${Math.floor(mins / 60)} h ${String(mins % 60).padStart(2, '0')}` : `${mins} min`;
}

function cardView(card) {
  return { title: card.t, artist: card.a, year: card.y ? String(card.y) : '', coverUrl: card.c,
    format: card.g, url: `https://www.discogs.com/master/${card.id.slice(1)}`, source: 'Discogs' };
}

function vcard(card, { count = 1, isNew = false, holo = false, onclick } = {}) {
  const b = el('button', { class: `vcard${holo ? ' holo' : ''}`, onclick },
    el('div', { class: 'frame' }, art(cardView(card)), holo ? el('span', { class: 'holo-fx' }) : null,
      holo ? el('span', { class: 'holo-tag', textContent: '✦ Holo' }) : null,
      el('span', { class: 'rlabel', textContent: RARITIES[card.r].label })),
    el('div', { class: 't', textContent: card.t }),
    el('div', { class: 'a', textContent: card.a }),
    count > 1 ? el('span', { class: 'dup', textContent: `×${count}` }) : null,
    isNew ? el('span', { class: 'new', textContent: 'Nouveau' }) : null);
  b.dataset.r = card.r;
  return b;
}

function openCardSheet(card, count, whoHas = '', actions = [], wish = true) {
  const v = cardView(card);
  openSheet({ ...v, catno: '', label: RARITIES[card.r].label, country: '' }, wish ? [...actions, wishButton(card)] : actions,
    [count > 1 ? `Tu l'as en ${count} exemplaires.` : '', whoHas].filter(Boolean).join(' '));
  $('#sheet-meta').replaceChildren(...[['Rareté', RARITIES[card.r].label], ['Année', v.year], ['Genre', card.g],
    ['Possédé par', `${card.h.toLocaleString('fr')} collectionneurs Discogs`], ['Recherché par', `${card.w.toLocaleString('fr')}`]]
    .filter(([, val]) => val).flatMap(([k, val]) => [el('dt', { textContent: k }), el('dd', { textContent: val })]));
}

function renderPacks() {
  const ready = Boolean(state.catalog);
  $('#packs-ready').hidden = !ready;
  $('#packs-unavailable').hidden = ready;
  if (!ready) {
    $('#packs-unavailable-why').textContent = state.catalogError || 'Chargement du catalogue…';
    return;
  }
  const cat = state.catalog;
  const left = packsLeft();
  $('#packs-left').textContent = left;
  $('#packs-left-label').textContent = left ? `pack${left > 1 ? 's' : ''} à ouvrir aujourd'hui` : 'Plus de packs pour aujourd\'hui';
  $('#packs-reset').textContent = `Nouveaux packs dans ${untilMidnightParis()}`;
  $('#btn-open-pack').disabled = left === 0;

  const owned = ownedBy(state.me.id);
  const myKeys = holoKeys(state.me.id);
  const holoCount = [...owned.values()].filter((e) => isHolo(e.card, myKeys)).length;
  $('#holo-count').textContent = holoCount
    ? `✦ ${holoCount} carte${holoCount > 1 ? 's' : ''} holo : tu as ces vinyles en vrai, elles comptent double.`
    : '✦ Scanne un vinyle que tu as en vrai : sa carte devient holo et compte double.';
  renderTrades();
  $('#disco-count').textContent = owned.size;
  $('#disco-total').textContent = ` / ${cat.cards.length.toLocaleString('fr')} disques`;
  $('#disco-bar').style.width = `${Math.max(owned.size ? 1 : 0, (owned.size / cat.cards.length) * 100)}%`;
  $('#rarity-chips').replaceChildren(...RARITIES.map((r) => {
    const have = [...owned.values()].filter((e) => e.card.r === r.id).length;
    const chip = el('span', { class: `rchip ${r.key}` }, `${r.label} `, el('i', { textContent: `${have}/${cat.byRarity[r.id].length}` }));
    chip.style.color = `var(--r${r.id})`;
    return chip;
  }));

  // ranking
  const ranking = state.members.map((m) => {
    const o = ownedBy(m.id);
    const cards = [...o.values()];
    return { m, size: o.size, score: scoreWithHolo(o, holoKeys(m.id)), legend: cards.filter((e) => e.card.r === 4).length,
      ultra: cards.filter((e) => e.card.r === 5).length };
  }).filter((x) => x.size || x.m.id === state.me.id).sort((a, b) => b.score - a.score);
  const ultraCount = (m) => ranking.find((x) => x.m === m)?.ultra ?? 0;
  $('#ranking').replaceChildren(...ranking.map((x, i) => el('li', { class: x.m.id === state.me.id ? 'me' : '' },
    el('span', { class: 'pos', textContent: i + 1 }), avatar(x.m),
    el('span', { class: 'who' }, el('div', { class: 'name', textContent: x.m.name }),
      el('div', { class: 'sub', textContent: [plural(x.size, 'disque'), ultraCount(x.m) ? `${ultraCount(x.m)} ultra 🖤` : '',
        x.legend ? `${x.legend} légendaire${x.legend > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ') })),
    el('span', { class: 'pts', textContent: `${x.score} pts` }))));

  // filter + grid
  $('#rarity-filter').replaceChildren(...[{ id: -1, label: 'Tous' }, ...RARITIES].map((r) => {
    const b = el('button', { textContent: r.id === -1 ? 'Tous' : r.key === 'ultra' ? 'Ultra' : r.label, onclick: () => { state.rarityFilter = r.id; haptic(5); renderPacks(); } });
    b.setAttribute('aria-selected', String(state.rarityFilter === r.id));
    return b;
  }));
  const entries = [...owned.values()]
    .filter((e) => state.rarityFilter === -1 || e.card.r === state.rarityFilter)
    .sort((a, b) => b.card.r - a.card.r || b.firstAt.localeCompare(a.firstAt));
  $('#disco-empty').hidden = owned.size > 0;
  $('#list-disco').replaceChildren(...entries.map((e) => el('li', {}, vcard(e.card, { count: e.count, holo: isHolo(e.card, myKeys), onclick: () => {
    const others = state.members.filter((m) => m.id !== state.me.id && ownedBy(m.id).has(e.card.id));
    openCardSheet(e.card, e.count, others.length ? `Aussi chez ${others.map((m) => m.name).join(', ')}.` : 'Aucun pote ne l\'a encore.');
  } }))));
}

// Opening a pack: tear it, then flip the 5 cards one by one.
let opening = null;
async function openPack() {
  if (!state.catalog || opening?.busy) return;
  opening ??= {};
  opening.busy = true;
  try {
    const before = new Set(ownedBy(state.me.id).keys());
    const pack = await state.store.openPack(state.me.id, CATALOG_VERSION, { day: parisDay(), limit: PACKS_PER_DAY });
    state.packs = [...state.packs, pack];
    state.cols = null;
    const cards = drawPack(pack.seed, state.catalog);
    const fresh = new Set(cards.map((c) => c.id).filter((id) => !before.has(id)));
    showOpening(cards, fresh);
  } catch (err) {
    toast(err.message);
    await safeRefresh();
  } finally {
    opening.busy = false;
  }
}

function showOpening(cards, fresh) {
  const root = $('#opening');
  const packBtn = $('#opening-pack');
  root.hidden = false;
  root.classList.remove('ultra');
  root.style.setProperty('--glow', 'var(--accent)');
  packBtn.hidden = false;
  packBtn.className = 'pack-box big';
  $('#opening-cards').replaceChildren();
  $('#opening-actions').hidden = true;
  $('#opening-hint').textContent = '';
  if (!opening.overlay) {
    opening.overlay = true;
    pushOverlay(closeOpening);
  }
  let revealed = 0;
  const best = Math.max(...cards.map((c) => c.r));

  packBtn.onclick = () => {
    haptic(40);
    packBtn.classList.add('shake');
    setTimeout(() => { packBtn.classList.remove('shake'); packBtn.classList.add('burst'); }, 450);
    setTimeout(() => {
      packBtn.hidden = true;
      $('#opening-hint').textContent = 'Touche les disques pour les retourner';
      $('#opening-cards').replaceChildren(...cards.map((card, i) => {
        const f = el('button', { class: 'flip' }, el('div', { class: 'inner' },
          el('div', { class: 'back' }),
          el('div', { class: 'front' }, vcard(card, { isNew: fresh.has(card.id), holo: isHolo(card, holoKeys(state.me.id)) }))));
        f.dataset.r = card.r;
        f.querySelector('.back').style.animationDelay = `${i * 90}ms`;
        f.addEventListener('click', () => {
          if (f.classList.contains('shown')) return;
          f.classList.add('shown');
          haptic(card.r >= 3 ? [30, 40, 60] : 12);
          if (card.r >= 2) root.style.setProperty('--glow', `var(--r${card.r})`);
          revealed++;
          if (card.r === 5) {
            root.classList.add('ultra');
            haptic([60, 40, 60, 40, 200]);
            $('#opening-hint').textContent = '🖤 ULTRA LÉGENDAIRE 🖤';
          } else if (root.classList.contains('ultra')) { /* keep the ultra message */ }
          else if (card.r === 4) $('#opening-hint').textContent = '✨ LÉGENDAIRE ! ✨';
          else if (card.r === 3) $('#opening-hint').textContent = 'Épique !';
          if (revealed === cards.length) finishOpening(cards, fresh, best);
        });
        return f;
      }));
    }, 900);
  };
}

function finishOpening(cards, fresh) {
  const left = packsLeft();
  if (!/LÉGENDAIRE|Épique/i.test($('#opening-hint').textContent)) {
    $('#opening-hint').textContent = fresh.size ? `${plural(fresh.size, 'nouveau disque')} dans ta discothèque` : 'Que des doublons cette fois…';
  }
  $('#btn-next-pack').hidden = left === 0;
  $('#btn-next-pack').textContent = `Ouvrir le suivant (${left})`;
  $('#opening-actions').hidden = false;
}

function closeOpening() {
  $('#opening').hidden = true;
  if (opening) opening.overlay = false;
  renderAll();
}

$('#btn-open-pack').addEventListener('click', openPack);
$('#btn-close-opening').addEventListener('click', popOverlay);
$('#btn-next-pack').addEventListener('click', openPack);

// ---------- trades ----------
const cardById = (id) => state.catalog?.byId.get(id);

function miniCard(id) {
  const card = cardById(id);
  return card ? vcard(card, { onclick: () => openCardSheet(card, 1) }) : el('span', { class: 'hint', textContent: '?' });
}

function renderTrades() {
  const box = $('#trades');
  const me = state.me.id;
  if (!state.tradesEnabled || !state.catalog) { box.hidden = true; return; }
  const c = cols();
  const mineT = state.trades.filter((t) => t.from_member === me || t.to_member === me);
  const pending = mineT.filter((t) => t.status === 'pending').sort((a, b) => (b.to_member === me) - (a.to_member === me));
  const done = mineT.filter((t) => t.status !== 'pending').sort((a, b) => (b.decided_at ?? '').localeCompare(a.decided_at ?? '')).slice(0, 3);
  box.hidden = !pending.length && !done.length;
  $('#list-trades').replaceChildren(...[...pending, ...done].map((t) => {
    const incoming = t.to_member === me;
    const other = incoming ? t.from_member : t.to_member;
    const giveId = incoming ? t.want_card : t.give_card; // what I give
    const getId = incoming ? t.give_card : t.want_card;  // what I get
    const possible = tradePossible(t, c.byMember);
    let text;
    const actions = [];
    if (t.status === 'pending' && incoming) {
      text = possible ? `${memberName(other)} te propose un échange` : `${memberName(other)} te proposait un échange, mais une des cartes n'est plus disponible`;
      if (possible) {
        actions.push(actionButton('Accepter', 'primary small', async () => {
          await state.store.respondTrade(t.id, me, 'accept');
          haptic([30, 40, 80]);
          toast('🤝 Échange fait !');
          await refresh();
        }));
      }
      actions.push(actionButton(possible ? 'Refuser' : 'Retirer', 'small', async () => {
        await state.store.respondTrade(t.id, me, 'decline');
        await refresh();
      }));
    } else if (t.status === 'pending') {
      text = possible ? `En attente de ${memberName(other)}` : `Plus possible : une des cartes n'est plus disponible`;
      actions.push(actionButton('Annuler', 'small', async () => {
        await state.store.respondTrade(t.id, me, 'cancel');
        await refresh();
      }));
    } else {
      text = t.status === 'accepted'
        ? (c.applied.has(t.id) ? `🤝 Échangé avec ${memberName(other)}` : `Échange avec ${memberName(other)} annulé : carte plus disponible`)
        : t.status === 'declined' ? `${incoming ? 'Tu as refusé' : `${memberName(other)} a refusé`}` : 'Annulé';
    }
    return el('li', { class: `trade ${t.status}` },
      el('p', { class: 'trade-text', textContent: text }),
      el('div', { class: 'trade-cards' },
        el('div', {}, el('span', { class: 'trade-cap', textContent: 'Tu donnes' }), miniCard(giveId)),
        el('span', { class: 'trade-arrow', textContent: '⇄' }),
        el('div', {}, el('span', { class: 'trade-cap', textContent: 'Tu reçois' }), miniCard(getId))),
      actions.length ? el('div', { class: 'trade-actions' }, ...actions) : null);
  }));
}

/** Pick one of my cards to offer for a friend's card, then send the proposal. */
function openTradePicker(friendId, wantCard) {
  const theirs = ownedBy(friendId);
  const mineList = [...ownedBy(state.me.id).values()]
    .sort((a, b) => (b.count > 1) - (a.count > 1) || (!theirs.has(b.card.id)) - (!theirs.has(a.card.id)) || b.card.r - a.card.r);
  if (!mineList.length) { toast('Ouvre des packs pour avoir des cartes à échanger.'); return; }
  let chosen = null;
  const send = actionButton('Choisis une de tes cartes', 'primary', async () => {
    if (!chosen) return false;
    await state.store.proposeTrade(state.me.id, friendId, chosen.id, wantCard.id);
    haptic(30);
    toast(`📨 Proposition envoyée à ${memberName(friendId)}`);
    closeSheet();
    await refresh();
  });
  send.disabled = true;
  const grid = el('ul', { class: 'grid cards-grid picker' }, ...mineList.map((e) => {
    const b = vcard(e.card, { count: e.count, onclick: () => {
      chosen = e.card;
      $$('.picker .vcard').forEach((x) => x.classList.toggle('picked', x === b));
      send.textContent = `Proposer : ta carte « ${e.card.t} »`;
      send.disabled = false;
      haptic(5);
    } });
    return el('li', {}, b);
  }));
  openCardSheet(wantCard, 1, `Que donnes-tu à ${memberName(friendId)} en échange ? Tes doublons d'abord.`, [send, grid], false);
}

/** Tell me once about new trade proposals. */
function notifyTrades() {
  if (!state.tradesEnabled || !state.me) return;
  const key = `vinyle-scan.seen-trades.${state.me.id}`;
  let seen;
  try { seen = new Set(JSON.parse(localStorage.getItem(key) ?? '[]')); } catch { seen = new Set(); }
  const fresh = state.trades.filter((t) => t.status === 'pending' && t.to_member === state.me.id && !seen.has(t.id));
  if (!fresh.length) return;
  toast(fresh.length > 1 ? `📬 ${fresh.length} propositions d'échange (onglet Packs)` : `📬 ${memberName(fresh[0].from_member)} te propose un échange (onglet Packs)`);
  for (const t of fresh) seen.add(t.id);
  localStorage.setItem(key, JSON.stringify([...seen].slice(-200)));
}

// ---------- settings ----------
$('#discogs-token').value = localStorage.getItem(TOKEN_KEY) ?? '';
$('#form-discogs').addEventListener('submit', (e) => {
  e.preventDefault();
  const token = $('#discogs-token').value.trim();
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
  $('#discogs-token').blur();
  toast(token ? 'Jeton Discogs enregistré' : 'Jeton Discogs supprimé');
});

$('#btn-switch-member').addEventListener('click', () => enterGroup(state.store.groupCode).catch((err) => toast(err.message)));
$('#btn-logout').addEventListener('click', () => {
  if (!confirm('Quitter le groupe sur ce téléphone ? Tes disques restent enregistrés.')) return;
  localStorage.removeItem(SESSION_KEY);
  state.me = null;
  $('#group-code').value = '';
  showLogin('group');
});

// ---------- render ----------
function renderAll() {
  if (!state.me) return;
  const c = mine(LISTS.collection).length;
  const w = mine(LISTS.wishlist).length;
  $('#count-collection').textContent = c || '';
  $('#count-wishlist').textContent = w || '';
  updateNavbar();
  if (state.tab === 'scan') { renderResults(); renderAlert(); }
  if (state.tab === 'collection') renderCollection();
  if (state.tab === 'wishlist') renderWishlist();
  if (state.tab === 'friends') renderFriends();
  if (state.tab === 'packs') renderPacks();
  const left = packsLeft();
  const incoming = state.tradesEnabled ? state.trades.filter((t) => t.status === 'pending' && t.to_member === state.me.id).length : 0;
  $('#count-packs').textContent = incoming ? `${incoming}✉` : (state.packsLoaded && left ? left : '');
}

// ---------- start ----------
(function boot() {
  let session = null;
  try { session = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null'); } catch { /* ignore */ }
  if (session?.groupCode && session?.me?.id) {
    state.store = openStore(session.groupCode, config);
    state.me = session.me;
    startApp();
  } else {
    showLogin('group');
  }
})();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
