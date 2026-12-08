import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

// The maintenance scripts run with plain Node, not through Next or vitest, so
// check the modules they import load that way.
const targets = [
  ["src/server/services/paynetSessionLifecycle.js", "releaseLeakedPaynetReservations"],
  ["src/server/services/visitDataMaintenance.js", "anonymizeLegacyVisits"],
];

describe("ops maintenance imports under plain node", () => {
  it.each(targets)("%s loads", (modulePath, exportName) => {
    const script = `
      import { registerNextResolveHook } from "./ops/runtime/nextResolveHook.mjs";
      registerNextResolveHook();
      const mod = await import(${JSON.stringify(`./${modulePath}`)});
      console.log(typeof mod[${JSON.stringify(exportName)}]);
      process.exit(0);
    `;
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, NODE_ENV: "test", LOG_LEVEL: "silent" },
      timeout: 60_000,
    });
    expect(output.trim().split("\n").pop()).toBe("function");
  }, 60_000);
});
