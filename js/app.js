import { describeBarcode } from './barcode.js';
import { lookupBarcode, lookupByName } from './lookup.js';
import { openStore, findInGroup, normalizeGroupCode, normalizeName, LISTS } from './store.js';
import { Scanner } from './scanner.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const SESSION_KEY = 'vinyle-scan.session';
const TOKEN_KEY = 'vinyle-scan.discogs-token';
const config = { url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY };
const TITLES = { scan: 'Scanner', collection: 'Ma collection', wishlist: 'Mes envies', friends: 'Potes', settings: 'Réglages' };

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
};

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
  const [members, items] = await Promise.all([state.store.listMembers(), state.store.listItems()]);
  state.members = members;
  state.items = items;
  renderAll();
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
  const add = (listName, label, cls) => actionButton(label, cls, async () => {
    const rec = { ...record, barcode: record.barcode || state.lastBarcode };
    await state.store.addItem(state.me.id, listName, rec);
    haptic(30);
    toast(listName === LISTS.collection ? 'Ajouté à ta collection' : 'Ajouté à tes envies');
    closeSheet();
    await refresh();
  });
  const actions = [];
  if (inCollection) actions.push(el('p', { class: 'hint center', textContent: '✓ Déjà dans ta collection' }));
  else if (inWishlist) actions.push(add(LISTS.collection, 'Je l\'ai : ajouter à ma collection', 'primary'),
    el('p', { class: 'hint center', textContent: '✓ Déjà dans tes envies' }));
  else actions.push(add(LISTS.collection, 'Ajouter à ma collection', 'primary'), add(LISTS.wishlist, 'Ajouter à mes envies', ''));
  openSheet(record, actions);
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
  $('#list-collection').replaceChildren(...items.map((item) => tile(item, () => openSheet(item, [
    confirmButton('Retirer de ma collection', 'Confirmer : retirer', async () => {
      await state.store.removeItem(item.id);
      closeSheet();
      toast('Retiré de ta collection');
      await refresh();
    }),
  ]))));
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
  const items = listOf(id, state.friendList);
  $('#friend-empty').textContent = items.length ? '' : state.friendList === LISTS.wishlist
    ? `${memberName(id)} n'a pas encore de liste d'envies.` : `${memberName(id)} n'a pas encore scanné de disque.`;
  $('#list-friend').replaceChildren(...sortItems(items, state.friendList === LISTS.collection ? 'artist' : 'added').map((item) => {
    const others = item.list === LISTS.wishlist ? ownersOf(item, id) : [];
    const iHaveIt = item.list === LISTS.collection && ownersOf(item, id).some((o) => o.memberId === state.me.id);
    const who = item.list === LISTS.wishlist
      ? (others.length ? `Déjà chez ${names(others)} : un prêt plutôt qu'un cadeau ?` : 'Personne ne l\'a dans le groupe : bonne idée cadeau !')
      : (iHaveIt ? 'Tu l\'as aussi.' : '');
    return tile(item, () => openSheet(item, [], who), others.length ? `Chez ${names(others)}` : (iHaveIt ? 'Toi aussi' : ''));
  }));
}

$$('[data-friend-list]').forEach((b) => b.addEventListener('click', () => {
  state.friendList = b.dataset.friendList;
  haptic(5);
  renderFriend();
}));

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
