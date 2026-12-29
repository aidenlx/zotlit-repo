import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  createZoteroProfile,
  launchZotero,
  prepareZoteroProfile,
  ZOTERO_BASELINE_PREFS,
} from "./zotero-profile.ts";

let root: string;
const read = (name: string) => readFile(join(root, name), "utf8");

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zotlit-zotero-profile-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

it("corrects the prefs of a used profile and keeps the lines of its owner", async () => {
  await writeFile(
    join(root, "user.js"),
    'user_pref("extensions.zotero.firstRun2", true);\r\nuser_pref("ui.key", 1);\r\n',
  );

  prepareZoteroProfile(root);
  const once = await read("user.js");
  prepareZoteroProfile(root);

  expect(await read("user.js")).toBe(once);
  expect(once.match(/firstRun2.*/gu)).toEqual(['firstRun2", false);']);
  expect(once).toContain('user_pref("ui.key", 1);');
});

it("keeps the prefs.js that Zotero wrote when the profile opens again", async () => {
  await writeFile(join(root, "prefs.js"), "// written by Zotero\n");

  createZoteroProfile(root);

  expect(await read("prefs.js")).toBe("// written by Zotero\n");
});

it.skipIf(process.platform === "win32")(
  "prepares a profile that nothing prepared before Zotero starts on it",
  async () => {
    const binaryPath = join(root, "zotero");
    await writeFile(
      binaryPath,
      `#!/bin/sh\ncat "${root}/user.js" > "${root}/seen"\n`,
    );
    await chmod(binaryPath, 0o755);

    await once(launchZotero({ binaryPath, profileDir: root }), "exit");

    const seen = await read("seen");
    for (const name of Object.keys(ZOTERO_BASELINE_PREFS))
      expect(seen).toContain(`user_pref("${name}", false);`);
  },
);
