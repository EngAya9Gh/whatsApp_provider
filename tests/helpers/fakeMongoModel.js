/**
 * In-memory stand-in for a Mongoose model, enough for the store integration (modules/stores) to run without
 * MongoDB: find / findOne / findById (with sort, limit, lean), findOneAndUpdate (upsert), findOneAndDelete,
 * updateOne / updateMany (upsert), deleteMany, create. Queries: equality on dotted paths and $exists, $ne, $in,
 * $gt, $gte, $lt, $lte. Updates: $set, $setOnInsert, $unset, $push ($each, $slice). Ids are 24-hex strings.
 */
const crypto = require('crypto');

const newId = () => crypto.randomBytes(12).toString('hex');
const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
function set(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) { if (o[k] == null || typeof o[k] !== 'object') o[k] = {}; o = o[k]; }
  o[keys.at(-1)] = value;
}
function unset(obj, path) {
  const keys = path.split('.');
  const parent = keys.length > 1 ? get(obj, keys.slice(0, -1).join('.')) : obj;
  if (parent) delete parent[keys.at(-1)];
}
const same = (a, b) => (a instanceof Date || b instanceof Date ? +new Date(a) === +new Date(b) : String(a) === String(b));
const cmp = (a, b) => (a instanceof Date || b instanceof Date ? +new Date(a) - +new Date(b) : a < b ? -1 : a > b ? 1 : 0);

function matches(row, query = {}) {
  return Object.entries(query).every(([path, cond]) => {
    const v = get(row, path);
    if (cond && typeof cond === 'object' && !(cond instanceof Date) && Object.keys(cond).some(k => k.startsWith('$'))) {
      return Object.entries(cond).every(([op, x]) => ({
        $exists: () => (x ? v !== undefined : v === undefined),
        $ne: () => (x === null ? v != null : v === undefined || !same(v, x)),
        $in: () => x.some(y => same(v, y)),
        $gt: () => v != null && cmp(v, x) > 0,
        $gte: () => v != null && cmp(v, x) >= 0,
        $lt: () => v != null && cmp(v, x) < 0,
        $lte: () => v != null && cmp(v, x) <= 0
      }[op] || (() => { throw new Error(`fakeMongoModel: ${op} not supported`); }))());
    }
    if (cond === null) return v == null;
    return v !== undefined && same(v, cond);
  });
}

function applyUpdate(row, update, inserting) {
  for (const [path, value] of Object.entries(update.$set || {})) set(row, path, value);
  if (inserting) for (const [path, value] of Object.entries(update.$setOnInsert || {})) if (get(row, path) === undefined) set(row, path, JSON.parse(JSON.stringify(value)));
  for (const path of Object.keys(update.$unset || {})) unset(row, path);
  for (const [path, spec] of Object.entries(update.$push || {})) {
    const list = Array.isArray(get(row, path)) ? get(row, path) : [];
    const added = spec && spec.$each ? spec.$each : [spec];
    let next = [...list, ...added];
    if (spec && typeof spec.$slice === 'number') next = spec.$slice < 0 ? next.slice(spec.$slice) : next.slice(0, spec.$slice);
    set(row, path, next);
  }
  // A plain object with no operators replaces the fields
  if (!Object.keys(update).some(k => k.startsWith('$'))) Object.assign(row, update);
}

function createFakeModel(rows = [], { timestamps = true } = {}) {
  const now = () => new Date();
  const doc = (row) => {
    if (!row) return null;
    return Object.assign(Object.create({
      save: async function () { const i = rows.findIndex(r => r._id === this._id); const plain = { ...this }; if (timestamps) plain.updatedAt = now(); rows[i] = plain; return this; },
      markModified() {},
      toObject: function () { return JSON.parse(JSON.stringify({ ...this }), (k, v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? new Date(v) : v)); }
    }), JSON.parse(JSON.stringify(row), (k, v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? new Date(v) : v)));
  };
  const plain = (row) => (row ? JSON.parse(JSON.stringify(row), (k, v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? new Date(v) : v)) : null);

  class Query {
    constructor(run) { this.run = run; this._sort = null; this._limit = null; this._lean = false; }
    sort(spec) { this._sort = spec; return this; }
    limit(n) { this._limit = n; return this; }
    select() { return this; }
    lean() { this._lean = true; return this; }
    exec() {
      let list = this.run();
      if (this._sort) {
        const [[key, dir]] = Object.entries(this._sort);
        list = [...list].sort((a, b) => cmp(get(a, key) ?? 0, get(b, key) ?? 0) * (dir < 0 ? -1 : 1));
      }
      if (this._limit) list = list.slice(0, this._limit);
      return list;
    }
    then(resolve, reject) { return Promise.resolve().then(() => this.result()).then(resolve, reject); }
    result() { return this.exec().map(r => (this._lean ? plain(r) : doc(r))); }
  }
  class OneQuery extends Query {
    result() { const [r] = this.exec(); return this._lean ? plain(r) : doc(r); }
  }

  function upsertRow(query, update) {
    const row = { _id: newId() };
    for (const [path, value] of Object.entries(query)) if (!path.startsWith('$') && (value === null || typeof value !== 'object' || value instanceof Date)) set(row, path, value);
    if (timestamps) { row.createdAt = now(); row.updatedAt = now(); }
    applyUpdate(row, update, true);
    rows.push(row);
    return row;
  }

  return {
    rows,
    find: (q) => new Query(() => rows.filter(r => matches(r, q))),
    findOne: (q) => new OneQuery(() => rows.filter(r => matches(r, q))),
    findById: (id) => new OneQuery(() => rows.filter(r => same(r._id, id))),
    async findOneAndUpdate(q, update, opts = {}) {
      let row = rows.find(r => matches(r, q));
      if (!row) {
        if (!opts.upsert) return null;
        row = upsertRow(q, update);
      } else {
        applyUpdate(row, update, false);
        if (timestamps) row.updatedAt = now();
      }
      return doc(row);
    },
    async findOneAndDelete(q) {
      const i = rows.findIndex(r => matches(r, q));
      if (i < 0) return null;
      const [row] = rows.splice(i, 1);
      return doc(row);
    },
    async updateOne(q, update, opts = {}) {
      const row = rows.find(r => matches(r, q));
      if (!row) {
        if (!opts.upsert) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
        upsertRow(q, update);
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
      }
      const before = JSON.stringify(row);
      applyUpdate(row, update, false);
      if (timestamps) row.updatedAt = now();
      return { matchedCount: 1, modifiedCount: before === JSON.stringify({ ...row, updatedAt: JSON.parse(before).updatedAt }) ? 0 : 1, upsertedCount: 0 };
    },
    async updateMany(q, update) {
      const hits = rows.filter(r => matches(r, q));
      hits.forEach(r => { applyUpdate(r, update, false); if (timestamps) r.updatedAt = now(); });
      return { matchedCount: hits.length, modifiedCount: hits.length };
    },
    async deleteMany(q) {
      const keep = rows.filter(r => !matches(r, q));
      const deletedCount = rows.length - keep.length;
      rows.splice(0, rows.length, ...keep);
      return { deletedCount };
    },
    async create(data) {
      const row = { _id: newId(), ...JSON.parse(JSON.stringify(data)) };
      if (timestamps) { row.createdAt = now(); row.updatedAt = now(); }
      rows.push(row);
      return doc(row);
    }
  };
}

module.exports = { createFakeModel, matches };
