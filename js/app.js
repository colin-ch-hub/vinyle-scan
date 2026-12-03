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

const state = {
  store: null,
  me: null,          // { id, name }
  members: [],
  items: [],         // every item of the group
  results: [],       // last lookup results
  lastBarcode: '',
  friendId: null,
  friendList: LISTS.wishlist,
};

// ---------- helpers ----------
function el(tag, props = {}, text) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  if (text !== undefined) node.textContent = text;
  return node;
}

let toastTimer;
function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2400);
}

function setStatus(message, isError = false, target = '#status') {
  const s = $(target);
  s.textContent = message;
  s.classList.toggle('error', isError);
}

const memberName = (id) => state.members.find((m) => m.id === id)?.name ?? '?';
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
const mine = (list) => state.items.filter((i) => i.member_id === state.me.id && i.list === list);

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
  } catch { /* le son est optionnel */ }
}

/** Lookup results and database rows use different field names. */
const view = (r) => ({
  title: r.title, artist: r.artist, year: r.year, country: r.country, label: r.label,
  catno: r.catno, format: r.format, coverUrl: r.coverUrl ?? r.cover_url, url: r.url, source: r.source,
});

function buildCard(record) {
  const v = view(record);
  const node = $('#card-template').content.firstElementChild.cloneNode(true);
  const img = $('.cover', node);
  const placeholder = () => img.replaceWith(el('div', { className: 'cover' }));
  if (v.coverUrl && /^https:\/\//.test(v.coverUrl)) {
    img.addEventListener('error', placeholder, { once: true });
    img.src = v.coverUrl;
  } else {
    placeholder();
  }
  $('.title', node).textContent = v.title || 'Sans titre';
  $('.artist', node).textContent = v.artist || 'Artiste inconnu';
  $('.meta', node).textContent = [v.year, v.country, v.label, v.catno].filter(Boolean).join(' · ');
  const actions = $('.actions', node);
  if (v.format) actions.append(el('span', { className: 'tag' }, v.format));
  if (v.url && /^https:\/\//.test(v.url)) {
    actions.append(el('a', { href: v.url, target: '_blank', rel: 'noopener', className: 'button' }, v.source || 'Fiche'));
  }
  return node;
}

function button(label, className, onClick) {
  const b = el('button', { className }, label);
  b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      if ((await onClick()) === false) b.disabled = false;
    } catch (err) {
      toast(err.message);
      b.disabled = false;
    }
  });
  return b;
}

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
  if (step === 'group') $('#group-code').focus();
}

async function enterGroup(code) {
  state.store = openStore(code, config);
  setStatus('Connexion…', false, '#login-status');
  const members = await state.store.listMembers();
  state.members = members;
  const buttons = $('#member-buttons');
  buttons.replaceChildren(...members.map((m) => {
    const b = el('button', {}, m.name);
    b.addEventListener('click', () => login(m));
    return b;
  }));
  $('#group-info').textContent = members.length
    ? `Groupe « ${code} » : ${plural(members.length, 'membre')}. Qui es-tu ?`
    : `Nouveau groupe « ${code} ». Tu es le premier : donne ce code à tes potes.`;
  showLogin('member');
}

function login(member) {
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
  try {
    login(await state.store.addMember(name));
  } catch (err) {
    setStatus(err.message, true, '#login-status');
  }
});

$('#btn-other-group').addEventListener('click', () => showLogin('group'));

// ---------- tabs ----------
function showTab(name) {
  $$('.tabs [data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  $$('[data-view]').forEach((v) => { v.hidden = v.dataset.view !== name; });
  if (name !== 'scan') stopCamera();
  if (name === 'friends') { state.friendId = null; renderFriends(); }
  if (name !== 'scan') safeRefresh();
  window.scrollTo(0, 0);
}
$$('.tabs [data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
$('#btn-me').addEventListener('click', () => showTab('settings'));

function startApp() {
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#local-banner').hidden = state.store.isShared;
  $('#btn-me').textContent = state.me.name;
  $('#settings-who').textContent = `Tu es ${state.me.name}, groupe « ${state.store.groupCode} ».`;
  showTab('scan');
  safeRefresh();
}

// ---------- scan & search ----------
function renderAlert() {
  const box = $('#alert');
  if (!state.results.length && !state.lastBarcode) { box.hidden = true; return; }
  const { owners, wishers } = findInGroup(state.results, state.items, { barcode: state.lastBarcode });
  const others = owners.filter((o) => o.memberId !== state.me.id);
  const meOwner = owners.find((o) => o.memberId === state.me.id);
  if (!state.results.length && !owners.length && !wishers.length) { box.hidden = true; return; }

  const lines = [];
  if (others.length) {
    lines.push(el('p', { className: 'big' }, `Déjà chez : ${others.map((o) => memberName(o.memberId)).join(', ')}`));
    for (const o of others) {
      const ed = [o.item.year, o.item.label].filter(Boolean).join(', ');
      lines.push(el('p', { className: 'small muted' },
        `${memberName(o.memberId)} : ${o.sameEdition ? 'la même édition' : `une autre édition${ed ? ` (${ed})` : ''}`}`));
    }
  } else {
    lines.push(el('p', { className: 'big' }, 'Personne ne l\'a dans le groupe'));
  }
  if (meOwner) lines.push(el('p', { className: 'small' }, 'Tu l\'as déjà dans ta collection.'));
  const otherWishers = wishers.filter((w) => w.memberId !== state.me.id);
  if (otherWishers.length) {
    lines.push(el('p', {}, `🎁 Dans les envies de : ${otherWishers.map((w) => memberName(w.memberId)).join(', ')}`));
  }
  box.className = `alert ${others.length ? 'owned' : 'free'}`;
  box.replaceChildren(...lines);
  box.hidden = false;
}

function renderResults() {
  const list = $('#results');
  list.replaceChildren();
  for (const record of state.results) {
    const card = buildCard(record);
    const actions = $('.actions', card);
    const mineMatch = (listName) => mine(listName).some((i) =>
      i.source === record.source && i.source_id === record.sourceId);
    const inCollection = mineMatch(LISTS.collection);
    const inWishlist = mineMatch(LISTS.wishlist);
    const add = (listName, label) => button(label, 'primary', async () => {
      const rec = { ...record, barcode: record.barcode || state.lastBarcode };
      await state.store.addItem(state.me.id, listName, rec);
      toast(listName === LISTS.collection ? `« ${record.title} » ajouté à ta collection` : `« ${record.title} » ajouté à tes envies`);
      await refresh();
    });
    if (inCollection) actions.prepend(el('span', { className: 'tag' }, '✓ Dans ma collection'));
    else if (inWishlist) actions.prepend(el('span', { className: 'tag' }, '✓ Dans mes envies'));
    else actions.prepend(add(LISTS.collection, '+ Collection'), add(LISTS.wishlist, '+ Envies'));
    list.append(card);
  }
}

let lookupSeq = 0;
async function runLookup(kind, input) {
  const seq = ++lookupSeq;
  state.results = [];
  state.lastBarcode = kind === 'barcode' ? input : '';
  renderResults();
  renderAlert(); // instant answer from the barcode alone
  const label = kind === 'barcode' ? input : `« ${input} »`;
  setStatus(`Recherche de ${label}…`);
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
    const failed = errors.map((e) => `${e.source} : ${e.message}`).join(' ; ');
    if (results.length) {
      setStatus((results.length > 1 ? `${results.length} éditions trouvées : choisis la tienne.` : '1 édition trouvée.')
        + (onlyOtherFormats ? ' Aucune en vinyle, voici les autres formats.' : ''));
    } else if (failed && errors.length === (opts.discogsToken ? 2 : 1)) {
      setStatus(`Recherche impossible (${failed}).`, true);
    } else {
      setStatus(kind === 'barcode'
        ? 'Disque introuvable avec ce code. Essaie la recherche par nom juste au-dessus.'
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
  if (!kind || !valid) toast('Ce code-barres semble incomplet, je cherche quand même.');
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
  const cam = $('.camera');
  cam.classList.add('hit');
  setTimeout(() => cam.classList.remove('hit'), 600);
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
    $('.camera').classList.add('live');
    btn.textContent = 'Arrêter';
    btn.classList.remove('primary');
    $('#btn-torch').hidden = !scanner.torchSupported;
    setStatus('Vise le code-barres…');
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
  $('.camera').classList.remove('live');
  $('#btn-camera').textContent = 'Scanner';
  $('#btn-camera').classList.add('primary');
  $('#btn-torch').hidden = true;
}

$('#btn-camera').addEventListener('click', () => (scanner.running ? stopCamera() : startCamera()));
$('#btn-torch').addEventListener('click', async () => {
  torchOn = !torchOn;
  try { await scanner.setTorch(torchOn); } catch { torchOn = false; }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopCamera();
  else if (state.me) safeRefresh();
});

// ---------- my lists ----------
function sortItems(items, sort) {
  if (sort !== 'artist') return items; // already newest first
  const cmp = (a, b) => (a ?? '').localeCompare(b ?? '', 'fr', { sensitivity: 'base' });
  return items.slice().sort((a, b) => cmp(a.artist, b.artist) || cmp(a.year, b.year) || cmp(a.title, b.title));
}

function renderCollection() {
  const needle = $('#filter-collection').value.trim().toLowerCase();
  const all = mine(LISTS.collection);
  const items = sortItems(all, $('#sort-collection').value)
    .filter((i) => !needle || [i.artist, i.title, i.label, i.year].some((f) => (f ?? '').toLowerCase().includes(needle)));
  $('[data-view="collection"] .empty').hidden = all.length > 0;
  $('#list-collection').replaceChildren(...items.map((item) => {
    const card = buildCard(item);
    $('.actions', card).prepend(button('Supprimer', 'danger', async () => {
      if (!confirm(`Retirer « ${item.title} » de ta collection ?`)) return false;
      await state.store.removeItem(item.id);
      await refresh();
    }));
    return card;
  }));
}

function renderWishlist() {
  const items = mine(LISTS.wishlist);
  $('[data-view="wishlist"] .empty').hidden = items.length > 0;
  $('#list-wishlist').replaceChildren(...items.map((item) => {
    const card = buildCard(item);
    $('.actions', card).prepend(
      button('Reçu → collection', 'primary', async () => {
        await state.store.moveToCollection(item.id);
        toast(`« ${item.title} » est dans ta collection`);
        await refresh();
      }),
      button('Supprimer', 'danger', async () => {
        if (!confirm(`Retirer « ${item.title} » de tes envies ?`)) return false;
        await state.store.removeItem(item.id);
        await refresh();
      }),
    );
    return card;
  }));
}

$('#filter-collection').addEventListener('input', renderCollection);
$('#sort-collection').addEventListener('change', renderCollection);

// ---------- friends ----------
function renderFriends() {
  const friends = state.members.filter((m) => m.id !== state.me.id);
  const detail = $('#friend-detail');
  const list = $('#list-friends');
  if (state.friendId) {
    list.hidden = true;
    detail.hidden = false;
    renderFriend();
    return;
  }
  list.hidden = false;
  detail.hidden = true;
  if (!friends.length) {
    list.replaceChildren(el('li', { className: 'muted' },
      `Personne d'autre dans le groupe pour l'instant. Donne le code « ${state.store.groupCode} » à tes potes.`));
    return;
  }
  list.replaceChildren(...friends.map((f) => {
    const count = (l) => state.items.filter((i) => i.member_id === f.id && i.list === l).length;
    const b = el('button');
    b.append(el('span', { className: 'name' }, f.name),
      el('span', { className: 'counts' }, `${plural(count(LISTS.wishlist), 'envie')} · ${plural(count(LISTS.collection), 'disque')}`));
    b.addEventListener('click', () => {
      state.friendId = f.id;
      state.friendList = LISTS.wishlist;
      renderFriends();
      window.scrollTo(0, 0);
    });
    return el('li', {}).appendChild(b).parentNode;
  }));
}

function renderFriend() {
  const id = state.friendId;
  const of = (l) => state.items.filter((i) => i.member_id === id && i.list === l);
  $('#friend-name').textContent = memberName(id);
  $('#friend-count-wishlist').textContent = of(LISTS.wishlist).length;
  $('#friend-count-collection').textContent = of(LISTS.collection).length;
  $$('[data-friend-list]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.friendList === state.friendList)));
  const items = of(state.friendList);
  $('#friend-empty').textContent = items.length ? '' : state.friendList === LISTS.wishlist
    ? `${memberName(id)} n'a pas encore de liste d'envies.` : `${memberName(id)} n'a pas encore scanné de disque.`;
  $('#list-friend').replaceChildren(...sortItems(items, state.friendList === LISTS.collection ? 'artist' : 'added').map((item) => {
    const card = buildCard(item);
    if (item.list === LISTS.wishlist) {
      const { owners } = findInGroup([{ albumKey: item.album_key, titleKey: item.title_key, barcode: item.barcode,
        source: item.source, sourceId: item.source_id }], state.items);
      const others = owners.filter((o) => o.memberId !== id);
      if (others.length) {
        $('.info', card).append(el('p', { className: 'who' }, `Déjà chez ${others.map((o) => memberName(o.memberId)).join(', ')} `));
      }
    }
    return card;
  }));
}

$$('[data-friend-list]').forEach((b) => b.addEventListener('click', () => {
  state.friendList = b.dataset.friendList;
  renderFriend();
}));
$('#btn-back').addEventListener('click', () => { state.friendId = null; renderFriends(); });

// ---------- settings ----------
$('#discogs-token').value = localStorage.getItem(TOKEN_KEY) ?? '';
$('#form-discogs').addEventListener('submit', (e) => {
  e.preventDefault();
  const token = $('#discogs-token').value.trim();
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
  toast(token ? 'Jeton Discogs enregistré' : 'Jeton Discogs supprimé');
});

$('#btn-switch-member').addEventListener('click', () => enterGroup(state.store.groupCode).catch((err) => toast(err.message)));
$('#btn-logout').addEventListener('click', () => {
  localStorage.removeItem(SESSION_KEY);
  state.me = null;
  $('#group-code').value = '';
  showLogin('group');
});

// ---------- render ----------
function renderAll() {
  if (!state.me) return;
  $('#count-collection').textContent = mine(LISTS.collection).length;
  $('#count-wishlist').textContent = mine(LISTS.wishlist).length;
  renderResults();
  renderAlert();
  renderCollection();
  renderWishlist();
  if (!$('[data-view="friends"]').hidden) renderFriends();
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
