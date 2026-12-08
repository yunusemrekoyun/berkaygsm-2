import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

// Runs each host mail sender with a stub curl that saves the netrc it gets.
describe("host alert mails with a spaced Gmail app password", () => {
  let dir;
  let env;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ceplife-mail-"));
    writeFileSync(
      path.join(dir, ".env"),
      [
        "MAIL_FROM_ADDRESS=site@example.com",
        'MAIL_APP_PASSWORD="abcd efgh ijkl mnop"',
        "ALERT_EMAIL=owner@example.com",
        "",
      ].join("\n")
    );
    const curl = path.join(dir, "curl");
    writeFileSync(
      curl,
      `#!/usr/bin/env bash
while [[ $# -gt 0 ]]; do
  if [[ "$1" == "--netrc-file" ]]; then cp "$2" "${dir}/captured-netrc"; fi
  shift
done
exit 0
`
    );
    chmodSync(curl, 0o755);
    env = {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      CEPLIFE_ENV_FILE: path.join(dir, ".env"),
      MONITOR_STATE_DIR: dir,
    };
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const captured = () => readFileSync(path.join(dir, "captured-netrc"), "utf8").trim();
  const expected = "machine smtp.gmail.com login site@example.com password abcdefghijklmnop";

  it("monitor send_mail strips the spaces", () => {
    execFileSync("bash", ["-c", 'source ops/monitor/lib.sh && send_mail "Konu" "Metin"'], {
      cwd: repoRoot,
      env,
    });
    expect(captured()).toBe(expected);
  });

  it.each(["ops/backup/notify-failure.sh", "ops/cron/notify-failure.sh"])(
    "%s strips the spaces",
    (script) => {
      execFileSync("bash", [script, "test.service"], { cwd: repoRoot, env });
      expect(captured()).toBe(expected);
    }
  );
});
