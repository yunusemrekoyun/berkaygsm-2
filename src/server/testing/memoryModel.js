/**
 * Small in-memory stand-in for a Mongoose model, for tests that exercise real
 * controller/service code without a database. It supports the query surface
 * the payment flow uses: find/findOne/findById/findOneAndUpdate/updateOne/
 * create/exists/deleteOne/bulkWrite with $set/$inc/$setOnInsert, upsert and
 * the filter operators $in/$nin/$ne/$lt/$lte/$gt/$gte/$exists/$or.
 *
 * Every operation is applied synchronously when the query is awaited, so
 * Promise.all over two "requests" interleaves like two real requests would at
 * each await point.
 */
import mongoose from "mongoose";

function clone(value) {
  if (value == null || typeof value !== "object") return value;
  if (value instanceof mongoose.Types.ObjectId) return new mongoose.Types.ObjectId(String(value));
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Map) return new Map(value);
  if (Array.isArray(value)) return value.map(clone);
  if (typeof value.toObject === "function") return clone(value.toObject());
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
}

function isPlainObject(value) {
  return (
    value != null &&
    typeof value === "object" &&
    !(value instanceof Date) &&
    !(value instanceof mongoose.Types.ObjectId) &&
    !Array.isArray(value)
  );
}

function getPath(doc, path) {
  return path.split(".").reduce((acc, key) => {
    if (acc == null) return undefined;
    if (Array.isArray(acc) && /^\d+$/.test(key)) return acc[Number(key)];
    return acc[key];
  }, doc);
}

// Like MongoDB: a missing parent is created, but a dotted write under a
// parent that holds null (or another non-object) fails with PathNotViable.
function setPath(doc, path, value, { strict = false } = {}) {
  const keys = path.split(".");
  let cursor = doc;
  keys.slice(0, -1).forEach((key) => {
    if (cursor[key] === undefined) cursor[key] = {};
    else if (cursor[key] === null || typeof cursor[key] !== "object") {
      if (strict) {
        throw Object.assign(
          new Error(`Cannot create field '${keys[keys.length - 1]}' in element {${key}: ${JSON.stringify(cursor[key])}}`),
          { code: 28, codeName: "PathNotViable" }
        );
      }
      cursor[key] = {};
    }
    cursor = cursor[key];
  });
  cursor[keys[keys.length - 1]] = value;
}

function normalize(value) {
  if (value instanceof mongoose.Types.ObjectId) return String(value);
  if (value instanceof Date) return value.getTime();
  return value;
}

function equals(a, b) {
  if (a == null && b == null) return true;
  return normalize(a) === normalize(b);
}

function compare(value, cond, op) {
  if (value == null) return false;
  const a = normalize(value);
  const b = normalize(cond);
  if (op === "$lt") return a < b;
  if (op === "$lte") return a <= b;
  if (op === "$gt") return a > b;
  return a >= b;
}

function matchCondition(value, cond) {
  if (isPlainObject(cond) && Object.keys(cond).some((key) => key.startsWith("$"))) {
    return Object.entries(cond).every(([op, arg]) => {
      switch (op) {
        case "$in":
          return arg.some((candidate) =>
            Array.isArray(value) ? value.some((v) => equals(v, candidate)) : equals(value, candidate)
          );
        case "$nin":
          return !arg.some((candidate) =>
            Array.isArray(value) ? value.some((v) => equals(v, candidate)) : equals(value, candidate)
          );
        case "$ne":
          return !equals(value, arg);
        case "$exists":
          return arg ? value !== undefined : value === undefined;
        case "$lt":
        case "$lte":
        case "$gt":
        case "$gte":
          return compare(value, arg, op);
        case "$type":
          return arg === "string" ? typeof value === "string" : true;
        default:
          throw new Error(`memoryModel: unsupported operator ${op}`);
      }
    });
  }
  if (Array.isArray(value) && !Array.isArray(cond)) return value.some((v) => equals(v, cond));
  return equals(value, cond);
}

export function matches(doc, filter = {}) {
  return Object.entries(filter || {}).every(([key, cond]) => {
    if (key === "$or") return cond.some((sub) => matches(doc, sub));
    if (key === "$and") return cond.every((sub) => matches(doc, sub));
    return matchCondition(getPath(doc, key), cond);
  });
}

function applyUpdate(doc, update = {}, { inserting = false } = {}) {
  const hasOperators = Object.keys(update).some((key) => key.startsWith("$"));
  if (!hasOperators) {
    Object.assign(doc, clone(update));
    return;
  }
  const strict = { strict: true };
  for (const [path, value] of Object.entries(update.$set || {})) setPath(doc, path, clone(value), strict);
  for (const [path, value] of Object.entries(update.$inc || {})) {
    setPath(doc, path, Number(getPath(doc, path) || 0) + Number(value), strict);
  }
  if (inserting) {
    for (const [path, value] of Object.entries(update.$setOnInsert || {})) {
      setPath(doc, path, clone(value), strict);
    }
  }
}

function seedFromFilter(filter = {}) {
  const doc = {};
  for (const [key, cond] of Object.entries(filter)) {
    if (key.startsWith("$")) continue;
    if (isPlainObject(cond) && Object.keys(cond).some((k) => k.startsWith("$"))) continue;
    setPath(doc, key, clone(cond));
  }
  return doc;
}

function project(doc, select) {
  if (!select || !doc) return doc;
  // Selection is informational in tests; return the whole document.
  return doc;
}

/**
 * @param {object} [options]
 * @param {string} [options.name]
 * @param {() => object} [options.defaults] - extra defaults for every insert
 * @param {import("mongoose").Model} [options.schemaModel] - real Mongoose
 *   model: inserted documents are cast through its schema, so they carry the
 *   exact defaults (including null sub-documents) the database would store.
 */
// Millisecond clocks let two inserts share a createdAt, which makes
// "newest first" sorts flaky. Stamps that land in the same (or a just-used)
// millisecond are bumped so they stay strictly increasing; a clock moved far
// back on purpose (fake timers) is respected.
let lastStamp = 0;
function nextStamp() {
  let ts = Date.now();
  if (ts <= lastStamp && lastStamp - ts < 1000) ts = lastStamp + 1;
  lastStamp = ts;
  return new Date(ts);
}

export function createMemoryModel({ name = "Model", defaults = () => ({}), schemaModel = null } = {}) {
  const store = new Map();

  function castThroughSchema(raw) {
    if (!schemaModel) return clone(raw);
    const cast = new schemaModel(raw).toObject({ depopulate: true });
    return clone(cast);
  }

  function insert(raw) {
    const doc = { ...defaults(), ...castThroughSchema(raw) };
    if (!doc._id) doc._id = new mongoose.Types.ObjectId();
    const now = nextStamp();
    doc.createdAt = doc.createdAt || now;
    doc.updatedAt = now;
    store.set(String(doc._id), doc);
    return doc;
  }

  function query(run) {
    const state = { sort: null, limit: null, select: null };
    const chain = {
      select(value) {
        state.select = value;
        return chain;
      },
      sort(value) {
        state.sort = value;
        return chain;
      },
      limit(value) {
        state.limit = value;
        return chain;
      },
      session() {
        return chain;
      },
      lean() {
        return chain;
      },
      exec() {
        return Promise.resolve().then(() => run(state));
      },
      then(resolve, reject) {
        return chain.exec().then(resolve, reject);
      },
      catch(reject) {
        return chain.exec().catch(reject);
      },
    };
    return chain;
  }

  function findAll(filter, state = {}) {
    let rows = [...store.values()].filter((doc) => matches(doc, filter));
    if (state.sort && typeof state.sort === "object") {
      const [[key, dir]] = Object.entries(state.sort);
      rows = rows.sort((a, b) => {
        const av = normalize(getPath(a, key));
        const bv = normalize(getPath(b, key));
        if (av === bv) return 0;
        return (av > bv ? 1 : -1) * (dir < 0 ? -1 : 1);
      });
    }
    if (state.limit) rows = rows.slice(0, state.limit);
    return rows;
  }

  const model = {
    modelName: name,
    store,
    reset() {
      store.clear();
    },
    all() {
      return [...store.values()].map(clone);
    },
    get(id) {
      return clone(store.get(String(id)) || null);
    },
    insert(raw) {
      return clone(insert(raw));
    },
    find: (filter = {}) =>
      query((state) => findAll(filter, state).map((doc) => project(clone(doc), state.select))),
    findOne: (filter = {}) =>
      query((state) => {
        const [doc] = findAll(filter, { ...state, limit: 1 });
        return doc ? project(clone(doc), state.select) : null;
      }),
    findById: (id) => query(() => clone(store.get(String(id)) || null)),
    countDocuments: (filter = {}) => query(() => findAll(filter).length),
    exists: (filter = {}) =>
      query(() => {
        const [doc] = findAll(filter, { limit: 1 });
        return doc ? { _id: doc._id } : null;
      }),
    findOneAndUpdate: (filter, update, options = {}) =>
      query(() => {
        const [doc] = findAll(filter, { limit: 1 });
        if (!doc) {
          if (!options.upsert) return null;
          const created = insert(seedFromFilter(filter));
          applyUpdate(created, update, { inserting: true });
          return clone(created);
        }
        const before = clone(doc);
        applyUpdate(doc, update);
        doc.updatedAt = new Date();
        return options.new ? clone(doc) : before;
      }),
    findByIdAndUpdate: (id, update, options = {}) =>
      model.findOneAndUpdate({ _id: id }, update, options),
    updateOne: (filter, update) =>
      query(() => {
        const [doc] = findAll(filter, { limit: 1 });
        if (!doc) return { matchedCount: 0, modifiedCount: 0 };
        applyUpdate(doc, update);
        doc.updatedAt = new Date();
        return { matchedCount: 1, modifiedCount: 1 };
      }),
    deleteOne: (filter) =>
      query(() => {
        const [doc] = findAll(filter, { limit: 1 });
        if (doc) store.delete(String(doc._id));
        return { deletedCount: doc ? 1 : 0 };
      }),
    deleteMany: (filter) =>
      query(() => {
        const rows = findAll(filter);
        rows.forEach((doc) => store.delete(String(doc._id)));
        return { deletedCount: rows.length };
      }),
    async create(input) {
      await Promise.resolve();
      if (Array.isArray(input)) return input.map((raw) => ({ ...clone(insert(raw)) }));
      return clone(insert(input));
    },
    async bulkWrite(ops = []) {
      await Promise.resolve();
      for (const op of ops) {
        const { filter, update, upsert } = op.updateOne || {};
        const [doc] = findAll(filter, { limit: 1 });
        if (doc) applyUpdate(doc, update);
        else if (upsert) applyUpdate(insert(seedFromFilter(filter)), update, { inserting: true });
      }
      return { ok: 1 };
    },
  };
  return model;
}
