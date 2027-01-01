import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron } from "#__fixtures__/excerpt-image/electron-renderer.ts";

it("answers Annotation images and diagnostics in the Electron renderer", async () => {
  const report = await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/cli-image.browser.ts"),
    name: "annotationImageTrial",
    marker: "ANNOTATION_IMAGE_RESULT",
    alias: {
      obsidian: resolve(
        import.meta.dirname,
        "../../__fixtures__/excerpt-image/renderer-host.ts",
      ),
    },
  });
  expect(report).toEqual([
    "rendered",
    "cache",
    "zotero",
    "annotation-not-found",
    "not-an-image-annotation",
    "file-unavailable",
    "render-failed",
    "render-timeout",
  ]);
}, 60_000);
