"use client";

import { registerColorNames } from "../utils/colors.js";

/**
 * Registers the custom colour names loaded by the layout before any child
 * renders, so the server render and the hydrating client print the same
 * colour names. Silent: notifying subscribers during render is not allowed;
 * children render after this anyway.
 */
export default function ColorNamesBootstrap({ names = [], children }) {
  registerColorNames(names, { silent: true });
  return children;
}
