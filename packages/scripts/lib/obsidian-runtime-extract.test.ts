import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { $ } from "zx";

import { runAsarExtractScript } from "./obsidian-runtime-extract.ts";

it("hands a Windows archive path to the probe intact when Git Bash halves backslash pairs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "git-bash-"));
  const gitBashHalvingBackslashPairs = join(dir, "bash");
  writeFileSync(
    gitBashHalvingBackslashPairs,
    '#!/bin/bash\nexec bash -c "${2//\\\\\\\\/\\\\}"\n',
  );
  chmodSync(gitBashHalvingBackslashPairs, 0o755);
  const shell = $.shell;
  $.shell = gitBashHalvingBackslashPairs;
  onTestFinished(() => {
    $.shell = shell;
    rmSync(dir, { recursive: true, force: true });
  });
  const archive = String.raw`C:\Users\runneradmin\AppData\Roaming\obsidian\obsidian-1.15.1.asar`;

  const failure: unknown = await runAsarExtractScript(
    "probe-version.mjs",
    archive,
  ).then(
    () => undefined,
    (error: unknown) => error,
  );

  expect(failure).toMatchObject({ stderr: expect.stringContaining(archive) });
});
