// The user's collection, kept in localStorage.

const KEY = 'vinyle-scan.collection.v1';

export const CONDITIONS = ['', 'M', 'NM', 'VG+', 'VG', 'G+', 'G', 'F', 'P'];

export class Collection {
  constructor(storage = globalThis.localStorage) {
    this.storage = storage;
    this.items = this.#load();
  }

  #load() {
    try {
      const parsed = JSON.parse(this.storage.getItem(KEY) ?? '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  #save() {
    this.storage.setItem(KEY, JSON.stringify(this.items));
  }

  has(id) {
    return this.items.some((i) => i.id === id);
  }

  get(id) {
    return this.items.find((i) => i.id === id);
  }

  /** Add a release. Returns false if it is already in the collection. */
  add(record, now = new Date()) {
    if (!record?.id || this.has(record.id)) return false;
    this.items.unshift({ notes: '', condition: '', ...record, addedAt: now.toISOString() });
    this.#save();
    return true;
  }

  update(id, changes) {
    const item = this.get(id);
    if (!item) return false;
    Object.assign(item, changes, { id });
    this.#save();
    return true;
  }

  remove(id) {
    const before = this.items.length;
    this.items = this.items.filter((i) => i.id !== id);
    if (this.items.length !== before) this.#save();
    return this.items.length !== before;
  }

  /** Case-insensitive search across the visible fields, then sort. */
  query(text = '', sort = 'added') {
    const needle = text.trim().toLowerCase();
    const fields = ['artist', 'title', 'label', 'catno', 'barcode', 'year', 'notes'];
    const list = needle
      ? this.items.filter((i) => fields.some((f) => String(i[f] ?? '').toLowerCase().includes(needle)))
      : [...this.items];
    const by = (f) => (a, b) => String(a[f] ?? '').localeCompare(String(b[f] ?? ''), undefined, { sensitivity: 'base' });
    if (sort === 'artist') list.sort((a, b) => by('artist')(a, b) || by('year')(a, b) || by('title')(a, b));
    else if (sort === 'title') list.sort(by('title'));
    else if (sort === 'year') list.sort((a, b) => by('year')(a, b) || by('artist')(a, b));
    return list;
  }

  /** Merge items from an exported JSON array. Returns the number added. */
  import(items) {
    if (!Array.isArray(items)) throw new Error('Expected a JSON array of records');
    let added = 0;
    for (const item of items) {
      if (item && typeof item.id === 'string' && !this.has(item.id)) {
        this.items.push({ notes: '', condition: '', addedAt: new Date().toISOString(), ...item });
        added++;
      }
    }
    if (added) this.#save();
    return added;
  }

  toJSON() {
    return JSON.stringify(this.items, null, 2);
  }
}

const CSV_COLUMNS = ['artist', 'title', 'year', 'label', 'catno', 'format', 'country', 'barcode',
  'condition', 'notes', 'source', 'url', 'addedAt'];

function csvCell(value) {
  let s = String(value ?? '');
  // Neutralise spreadsheet formula injection.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(items) {
  const rows = [CSV_COLUMNS, ...items.map((i) => CSV_COLUMNS.map((c) => i[c]))];
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
