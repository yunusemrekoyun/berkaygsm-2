import {
  ColorNameError,
  deleteColorName,
  loadColorNamesSafe,
  upsertColorName,
} from "../services/colorNameService.js";

function sendError(res, error, fallback) {
  if (error instanceof ColorNameError) {
    return res.status(error.status).json({ message: error.message });
  }
  return res.status(500).json({ message: fallback });
}

/** Public GET: names of the custom colours. */
export async function listColorNames(req, res) {
  const colorNames = await loadColorNamesSafe();
  return res.json({ colorNames });
}

/** Admin PUT: name (or rename) a custom colour. */
export async function saveColorName(req, res) {
  try {
    const colorNames = await upsertColorName({
      value: req.body?.value,
      labels: req.body?.labels,
    });
    return res.json({ colorNames });
  } catch (error) {
    return sendError(res, error, "Renk adı kaydedilemedi");
  }
}

/** Admin DELETE: forget the name of a custom colour ("4D1821", no "#"). */
export async function removeColorName(req, res) {
  try {
    const colorNames = await deleteColorName(req.params?.value);
    return res.json({ colorNames });
  } catch (error) {
    return sendError(res, error, "Renk adı silinemedi");
  }
}
