import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Next.js only syncs useSearchParams/usePathname with a manual
// history.pushState/replaceState when the passed state is not its own
// (no __NA). Passing window.history.state leaves the router on the old URL,
// which once sent the shop's category filter back to the header category.
const SRC = fileURLToPath(new URL("..", import.meta.url));
const BAD = /history\.(?:push|replace)State\(\s*(?:window\.)?history\.state/;

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(jsx?|tsx?)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

describe("manual history updates", () => {
  it("never hand Next.js its own history state back", () => {
    const offenders = sourceFiles(SRC).filter((file) => BAD.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});
