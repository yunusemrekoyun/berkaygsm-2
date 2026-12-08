/**
 * Lets plain Node (ops scripts outside the Next bundle) load server modules
 * that import Next subpaths such as "next/cache". The next package has no
 * "exports" map, so Node's ESM resolver does not add the ".js" extension.
 * Outside a Next request revalidateTag only queues the tag and logs a
 * warning; the live app picks the change up on its own revalidate window.
 */
import { register } from "node:module";

const HOOK_SOURCE = `export async function resolve(specifier, context, next) {
  if (/^next\\/[a-z-]+$/.test(specifier)) {
    try {
      return await next(specifier, context);
    } catch (error) {
      if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
      return next(specifier + ".js", context);
    }
  }
  return next(specifier, context);
}`;

let registered = false;

export function registerNextResolveHook() {
  if (registered) return;
  registered = true;
  register(`data:text/javascript,${encodeURIComponent(HOOK_SOURCE)}`);
}
