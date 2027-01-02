import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

import type { PdfReader } from "@zotlit/pdf-reader";

import {
  adb,
  devicePoint,
  inObsidian,
  tapAt,
  waitForDevice,
} from "./android.ts";
import { PDF_PATH } from "./online-library.ts";

const pageIndex = () =>
  inObsidian(({ app }) => {
    const view = app.workspace.getLeavesOfType("zotlit-pdf")[0]?.view as
      | { reader?: PdfReader }
      | undefined;
    const state = view?.reader?.state.get();
    return state?.status === "ready" ? state.pageIndex : -1;
  }, undefined);

async function press(part: string, fraction = 0.5) {
  const { x, y } = await waitForDevice(
    () =>
      inObsidian(
        (_, { part, fraction }) => {
          const box = document
            .querySelector(`[data-zpr-part="${part}"]`)
            ?.getBoundingClientRect();
          if (!box || box.width === 0) throw new Error(part);
          return {
            x: box.left + box.width * fraction,
            y: box.top + box.height / 2,
          };
        },
        { part, fraction },
      ),
    { ready: () => true, what: part },
  );
  await tapAt(x, y);
}

it("returns from Obsidian and goes back to the first page after reading down", async () => {
  const { x, height } = await inObsidian(
    async ({ app }, pdf) => {
      const bytes = Uint8Array.from(atob(pdf), (c) => c.charCodeAt(0));
      const file = await app.vault.createBinary("Article.pdf", bytes.buffer);
      await app.workspace.getLeaf(false).openFile(file);
      return { x: innerWidth / 2, height: innerHeight };
    },
    await readFile(PDF_PATH, "base64"),
  );
  await waitForDevice(pageIndex, {
    ready: (page) => page === 0,
    what: "the opening page",
  });
  await adb([
    "shell",
    "input",
    "swipe",
    ...(await devicePoint(x, height * 0.72)),
    ...(await devicePoint(x, height * 0.23)),
    "360",
  ]);
  await waitForDevice(pageIndex, {
    ready: (page) => page > 0,
    what: "the next page",
  });
  await press("foot-slider");
  await press("show-obsidian");
  await press("show-reader");
  await press("foot-slider", 0.01);
  expect(
    await waitForDevice(pageIndex, {
      ready: (page) => page === 0,
      what: "the first page again",
    }),
  ).toBe(0);
});
