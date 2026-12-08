"use client";

import { useEffect } from "react";
import { notifyColorNames, registerColorNames } from "../utils/colors.js";

/**
 * Registers the custom colour names loaded by the layout before any child
 * renders, so the server render and the hydrating client print the same
 * colour names. Silent: notifying subscribers during render is not allowed;
 * children render after this anyway. A refresh or soft navigation can bring a
 * new list after mount; the render already stored it, so the effect only has
 * to tell subscribers (they skip the re-render when nothing changed).
 */
export default function ColorNamesBootstrap({ names = [], children }) {
  registerColorNames(names, { silent: true });
  useEffect(() => {
    registerColorNames(names, { silent: true });
    notifyColorNames();
  }, [names]);
  return children;
}
