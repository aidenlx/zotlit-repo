import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, win32 } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import {
  unimportedStylesheets,
  workspacePath,
} from "./stylesheet-importers.ts";

const root = await mkdtemp(join(tmpdir(), "zt-stylesheet-importers-"));
afterAll(() => rm(root, { recursive: true, force: true }));

const tree: Record<string, string> = {
  "packages/a/src/view.ts": 'import "./style.css";',
  "packages/a/src/style.css": ".a { color: red; }",
  "packages/b/src/view.ts":
    '// import "./style.css";\nexport const name = "b";',
  "packages/b/src/style.css": ".b { color: red; }",
  "packages/c/src/main.css": '@import "./theme.css";',
  "packages/c/src/main.ts": 'import "./main.css?inline";',
  "packages/c/src/theme.css": ":root { --c: red; }",
  "packages/d/build/build-css.ts":
    'import { join } from "node:path";\nexport const viewer = join(import.meta.dirname, "viewer.css");',
  "packages/d/src/viewer.css": ".d { color: red; }",
  "packages/d/src/style.test.ts": 'export const read = "style.css";',
  "packages/d/src/style.css": ".d { color: blue; }",
};
for (const [path, text] of Object.entries(tree)) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

describe("unimportedStylesheets", () => {
  it("names each stylesheet that no module or stylesheet imports by its path", async () => {
    const files = Object.keys(tree);
    expect(
      await unimportedStylesheets(
        root,
        files,
        files.filter((file) => file.endsWith(".css")),
      ),
    ).toEqual(["packages/b/src/style.css", "packages/d/src/style.css"]);
  });
});

describe("workspacePath", () => {
  it("names a stylesheet that Windows resolves with backslashes by its POSIX path", () => {
    expect(
      workspacePath("C:\\repo", "C:\\repo\\packages\\a\\src\\style.css", win32),
    ).toBe("packages/a/src/style.css");
  });
});
