import { afterEach, expect, it, vi } from "vitest";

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
  await expect(fillWindow()).resolves.toBe(false);
});
