// Names of custom (non-palette) colours.
//   GET    /api/color-names           -> { colorNames: [{ value, labels: { tr, en } }] }
//   PUT    /api/color-names           -> admin: name or rename a colour
//   DELETE /api/color-names/:hex      -> admin: forget a name (hex without "#")
// Every call returns the whole updated list and registers it, so the colour
// labels on the page update at once.
import { http } from "./client.js";
import { registerColorNames } from "../utils/colors.js";

function applyList(data) {
  const list = Array.isArray(data?.colorNames) ? data.colorNames : [];
  registerColorNames(list);
  return list;
}

export const colorNamesApi = {
  async list() {
    const data = await http(`/color-names`, { method: "GET" });
    return applyList(data);
  },

  async save({ value, labels }) {
    const data = await http(`/color-names`, {
      method: "PUT",
      body: { value, labels },
      auth: true,
      credentials: "include",
    });
    return applyList(data);
  },

  async remove(value) {
    const hex = String(value || "").replace(/^#/, "");
    const data = await http(`/color-names/${encodeURIComponent(hex)}`, {
      method: "DELETE",
      auth: true,
      credentials: "include",
    });
    return applyList(data);
  },
};
