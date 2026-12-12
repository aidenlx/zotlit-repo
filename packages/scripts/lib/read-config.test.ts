import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { readConfig } from "./read-config.ts";

it("reads a JSONC config with comments and a trailing comma", async () => {
  await using scratch = await mkdtempDisposable(
    join(tmpdir(), "zt-read-config-"),
  );
  const path = join(scratch.path, "tsconfig.review.json");
  await writeFile(
    path,
    '{\n  // the review program\n  "include": ["./src", "../../packages/notes/src"],\n}\n',
  );
  expect(readConfig(path)).toEqual({
    include: ["./src", "../../packages/notes/src"],
  });
});
