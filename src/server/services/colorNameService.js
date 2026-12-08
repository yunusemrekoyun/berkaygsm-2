// Global names for custom colours (see src/utils/colors.js). The list is
// tiny and read on every storefront/admin render and before every mail,
// legal document and print job, so it is cached in memory and expired on
// each admin write. The cache lives on globalThis so the API route bundle
// and the page bundles share it (and its invalidation).
import ColorName from "../models/ColorName.js";
import { connectDB, connectDBForRead } from "../config/db.js";
import { COLOR_VALUE_LOOKUP } from "../../constants/colorPalette.js";
import {
  canonicalHexColor,
  registerColorNames,
} from "../../utils/colors.js";
import { logger } from "../utils/logger.js";

export const COLOR_NAME_CACHE_TTL_MS = 5 * 60 * 1000;

const cache = (globalThis.__ceplifeColorNameCache ||= {
  list: null,
  loadedAt: 0,
  promise: null,
  generation: 0,
});

export class ColorNameError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "ColorNameError";
    this.status = status;
  }
}

export function shapeColorName(doc) {
  return {
    value: String(doc?.value || "").toUpperCase(),
    labels: {
      tr: String(doc?.labels?.tr || "").trim(),
      en: String(doc?.labels?.en || "").trim(),
    },
  };
}

async function fetchColorNames() {
  await connectDBForRead();
  const docs = await ColorName.find().sort({ value: 1 }).lean();
  return docs.map(shapeColorName).filter((entry) => entry.value);
}

/** Cached list of custom colour names; also refreshes the registry. */
export async function getColorNames({ fresh = false } = {}) {
  const cached =
    !fresh && cache.list && Date.now() - cache.loadedAt < COLOR_NAME_CACHE_TTL_MS;
  if (cached) return cache.list;
  if (cache.promise) return cache.promise;

  const generation = cache.generation;
  const promise = fetchColorNames()
    .then((list) => {
      // A write while this read was running makes its result stale.
      if (generation === cache.generation) {
        cache.list = list;
        cache.loadedAt = Date.now();
        registerColorNames(list);
      }
      return list;
    })
    .finally(() => {
      if (cache.promise === promise) cache.promise = null;
    });
  cache.promise = promise;
  return promise;
}

/**
 * Same as getColorNames() but never throws: when the database is down the
 * last known list (or none) is used and colours fall back to the nearest
 * palette name.
 */
export async function loadColorNamesSafe() {
  try {
    return await getColorNames();
  } catch (error) {
    logger.warn(
      { err: error?.message || String(error) },
      "Colour names could not be loaded"
    );
    return cache.list || [];
  }
}

/** Call before formatting colours on the server (mails, documents, prints). */
export async function ensureColorNamesRegistered() {
  const list = await loadColorNamesSafe();
  if (cache.list === list) registerColorNames(list);
  return list;
}

export function invalidateColorNames() {
  cache.generation += 1;
  cache.list = null;
  cache.loadedAt = 0;
  cache.promise = null;
}

function requireCustomHex(value) {
  const hex = canonicalHexColor(String(value ?? "").replace(/^%23/i, "#"));
  if (!hex) throw new ColorNameError("Geçerli bir renk kodu gerekli");
  if (COLOR_VALUE_LOOKUP.has(hex)) {
    throw new ColorNameError("Bu renk paletinde zaten adıyla var");
  }
  return hex;
}

/** Creates or renames a custom colour. Returns the whole updated list. */
export async function upsertColorName({ value, labels = {} }) {
  const hex = requireCustomHex(value);
  const tr = String(labels?.tr || "").trim();
  const en = String(labels?.en || "").trim();
  if (!tr) throw new ColorNameError("Türkçe renk adı zorunlu");

  await connectDB();
  await ColorName.findOneAndUpdate(
    { value: hex },
    { $set: { value: hex, labels: { tr, en } } },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
  );
  invalidateColorNames();
  return getColorNames({ fresh: true });
}

/** Removes a custom colour name. Returns the whole updated list. */
export async function deleteColorName(value) {
  const hex = canonicalHexColor(String(value ?? "").replace(/^%23/i, "#"));
  if (!hex) throw new ColorNameError("Geçerli bir renk kodu gerekli");
  await connectDB();
  const result = await ColorName.deleteOne({ value: hex });
  if (!result?.deletedCount) {
    throw new ColorNameError("Bu renk için kayıtlı bir ad yok", 404);
  }
  invalidateColorNames();
  return getColorNames({ fresh: true });
}
