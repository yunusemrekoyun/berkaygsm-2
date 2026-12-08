import { useSyncExternalStore } from "react";
import {
  getColorNamesVersion,
  subscribeColorNames,
} from "../utils/colors.js";

/**
 * Re-renders the caller when the custom colour names change (an admin named
 * or renamed a colour). Use the value as a memo dependency for colour labels.
 */
export function useColorNamesVersion() {
  return useSyncExternalStore(
    subscribeColorNames,
    getColorNamesVersion,
    getColorNamesVersion
  );
}
