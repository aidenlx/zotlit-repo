import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInThisContext } from "node:vm";
import { afterAll, describe, expect, it } from "vitest";

import { buildPlugin } from "./templates/scripts/build.mjs";

const scratch = await mkdtemp(join(tmpdir(), "zt-shell-build-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

const ENTRY = `
import url from "node:url";
import * as fs from "node:fs";
import { join } from "node:path";
import "node:net";
import os from "node:os";
export default class {
  run() {
    return [url.pathToFileURL("/a").href, fs.existsSync("/"), join("a", "b"), os.EOL];
  }
}
`;

describe("buildPlugin", () => {
  it("starts with the licence notices, and loads each Node built-in at its first use, with its interop", async () => {
    const entry = join(scratch, "entry.ts");
    const styles = join(scratch, "styles.css");
    const notices = join(scratch, "notices.txt");
    await writeFile(entry, ENTRY);
    await writeFile(styles, "");
    await writeFile(notices, "alpha 1.0.0 (MIT)\n\nCopyright © /* Alpha */\n");
    await buildPlugin({ entry, styles, notices, outDir: scratch });
    const code = await readFile(join(scratch, "main.js"), "utf8");

    expect(code).toMatch(
      /^\/\*\nalpha 1\.0\.0 \(MIT\)\n\nCopyright \(c\) \/\* Alpha \*\\\/\n\*\/\n/,
    );

    const loaded: string[] = [];
    const nodeRequire = createRequire(import.meta.url);
    const module = { exports: {} as new () => { run(): unknown[] } };
    const load = runInThisContext(
      `(function (module, exports, require) {${code}\n})`,
    ) as (
      module: object,
      exports: object,
      require: (id: string) => unknown,
    ) => void;
    load(module, module.exports, (id) => {
      loaded.push(id);
      return nodeRequire(id) as unknown;
    });
    expect(loaded).toEqual([]);

    expect(new module.exports().run()).toEqual([
      "file:///a",
      true,
      "a/b",
      "\n",
    ]);
    expect(loaded).toEqual(["node:url", "node:fs", "node:path", "node:os"]);
  });
});
