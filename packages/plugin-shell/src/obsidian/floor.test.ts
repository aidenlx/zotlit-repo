import { afterEach, expect, it, vi } from "vitest";

import { ZOTLIT_FLOOR } from "@zotlit/plugin-kernel/worker/zotlit-floor.ts";

import { fillWindow } from "./floor.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("stops before the floor piece on a WebView that cannot inflate raw deflate", async () => {
  vi.stubGlobal(
    "DecompressionStream",
    class {
      constructor(format: string) {
        throw new TypeError(`Unsupported compression format: '${format}'`);
      }
    },
  );
  const piece = vi.fn(() => Promise.resolve(""));
  await expect(fillWindow(ZOTLIT_FLOOR, piece)).resolves.toBe(false);
  expect(piece).not.toHaveBeenCalled();
});
