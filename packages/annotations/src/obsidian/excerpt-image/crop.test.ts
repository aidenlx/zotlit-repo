import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { binaryAssets } from "@zotlit/pdf-reader/test/vite";
import { EXCERPT_RENDERING_CASES } from "@zotlit/scripts/fixture/spec";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import type { CropReport } from "./__fixtures__/crop.browser.ts";

import {
  runInElectron,
  testElectron,
} from "#__fixtures__/excerpt-image/electron-renderer.ts";

async function trialData() {
  const assets = resolve(
    await getWorkspaceRoot(import.meta.dirname),
    "packages/scripts/lib/fixture/assets",
  );
  return {
    pdf: await readFile(
      resolve(assets, "excerpt-rendering/excerpt-rendering.pdf"),
      "base64",
    ),
    textPdf: await readFile(
      resolve(assets, "rougier-2014/rougier-2014.pdf"),
      "base64",
    ),
    cases: EXCERPT_RENDERING_CASES,
  };
}

it.skipIf(!testElectron)(
  "crops the Fixture excerpt cases through PdfEngine.load to the expected pixels",
  async () => {
    const data = JSON.stringify(await trialData());
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "__fixtures__/crop.browser.ts"),
      name: "excerptCropTrial",
      marker: "EXCERPT_CROP_RESULT",
      plugins: [
        binaryAssets,
        {
          name: "excerpt-crop-trial-data",
          config: () => ({ define: { __EXCERPT_CROP_TRIAL__: data } }),
        },
      ],
      alias: {
        "node:crypto": resolve(
          import.meta.dirname,
          "../../__fixtures__/excerpt-image/renderer-hash.ts",
        ),
      },
      timeoutMs: 120_000,
    })) as CropReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    expect(report.cases).toEqual(
      EXCERPT_RENDERING_CASES.map(({ id, expected }) => ({
        id,
        mimeType: "image/webp",
        width: expected.width,
        height: expected.height,
        samples: expected.samples.map((sample) => sample.slice(2)),
      })),
    );
    expect(report.loads).toEqual({
      borrowed: 0,
      detached: EXCERPT_RENDERING_CASES.length,
      fileOpens: EXCERPT_RENDERING_CASES.length,
      documentLoads: 1,
    });
    expect(report.workers).toEqual(["zotlit-pdfjs"]);
    expect(report.resident).toEqual({
      documentOpen: true,
      renderTaskActive: false,
      canvas: null,
    });
    expect(report.released).toEqual({
      documentOpen: false,
      jobActive: false,
      fileOpen: false,
    });
    expect(report.popout.bytes).toBeGreaterThan(0);
    expect(report.popout).toMatchObject({ borrowed: 2, sameAsMain: true });
    const [first] = EXCERPT_RENDERING_CASES;
    expect(report.cancelled).toEqual({
      held: {
        phase: "document-loading",
        jobActive: true,
        fileOpen: true,
        documentOpen: true,
      },
      outcome: "AbortError",
      load: { name: "PdfLoadError", reason: "aborted" },
      after: {
        phase: "idle",
        jobActive: false,
        fileOpen: false,
        documentOpen: false,
      },
      retry: {
        id: first!.id,
        mimeType: "image/webp",
        width: first!.expected.width,
        height: first!.expected.height,
        samples: first!.expected.samples.map((sample) => sample.slice(2)),
      },
      loads: { borrowed: 0, detached: 1, fileOpens: 2, documentLoads: 2 },
    });
  },
  150_000,
);
