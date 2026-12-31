import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizePath } from "vite";
import { expect, it } from "vitest";

import { buildConstants } from "@zotlit/config/vitest";
import { runInElectron, testElectron } from "@zotlit/electron-renderer";
import { obsidianSetupFile } from "@zotlit/obsidian-kit/vitest";

import { mountInChunks } from "./dom.ts";
import type { run } from "./rows.browser-test.ts";

const rows = Array.from({ length: 1000 }, (_, index) => index);

it("mounts every row of a large list, across tasks", async () => {
  const mounted: number[] = [];
  const mount = mountInChunks(
    rows,
    (row) => mounted.push(row),
    () => true,
  );
  expect(mounted.length).toBeGreaterThan(0);
  expect(mounted.length).toBeLessThan(rows.length);
  await mount;
  expect(mounted).toEqual(rows);
});

it("mounts no more rows of a list that left the screen", async () => {
  let isShown = true;
  const mounted: number[] = [];
  const mount = mountInChunks(
    rows,
    (row) => mounted.push(row),
    () => isShown,
  );
  const first = mounted.length;
  isShown = false;
  await mount;
  expect(mounted).toHaveLength(first);
});

it.skipIf(!testElectron)(
  "mounts the rows of a large group when it opens, with the statuses recorded before",
  async () => {
    const entry = resolve(import.meta.dirname, "rows.browser-test.ts");
    const report = (await runInElectron({
      entry,
      name: "batchRowsTrial",
      marker: "BATCH_ROWS_RESULT",
      alias: {
        obsidian: fileURLToPath(
          import.meta.resolve("@zotlit/obsidian-kit/__mocks__/obsidian.ts"),
        ),
      },
      plugins: [
        {
          name: "obsidian-dom-setup",
          transform: (code, id) =>
            id === normalizePath(entry)
              ? `import ${JSON.stringify(obsidianSetupFile)};\n${code}`
              : null,
        },
      ],
      define: buildConstants,
      timeoutMs: 60_000,
    })) as Awaited<ReturnType<typeof run>>;
    const opened = {
      isOpenAtFirst: false,
      rowsAtFirst: 0,
      statuses: { first: "failed", second: "pending", last: "done" },
      rows: rows.length,
    };
    expect(report).toEqual({ flat: opened, hierarchy: opened });
  },
  90_000,
);
