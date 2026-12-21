import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import {
  runInElectron,
  testElectron,
} from "@zotlit/annotations/__fixtures__/excerpt-image/electron-renderer.ts";
import type { EncodeReport } from "@zotlit/annotations/core/excerpt-image/encode.browser-test.ts";
import type { ChromiumQueueReport } from "@zotlit/annotations/core/excerpt-image/queue-chromium.browser-test.ts";
import { readDesktopPaint } from "@zotlit/scripts/desktop-paint";

it.skipIf(!testElectron)(
  "measures the lossless WebP and PNG encoders",
  async () => {
    const report = (await runInElectron({
      entry: fileURLToPath(
        import.meta
          .resolve("@zotlit/annotations/core/excerpt-image/encode.bench.ts"),
      ),
      name: "excerptEncodeBenchmark",
      marker: "EXCERPT_ENCODE_BENCHMARK",
      timeoutMs: 60_000,
    })) as EncodeReport;
    for (const crop of report.measurements) {
      expect(crop.pngMs).toBeDefined();
      expect(crop.webpMs).toBeDefined();
    }
    const serialized = `${JSON.stringify(report, null, 2)}\n`;
    const out = process.env.ZOTLIT_WEBP_MEASUREMENTS_OUT;
    if (out) await writeFile(out, serialized, "utf8");
    else process.stdout.write(serialized);
  },
);

it.skipIf(!testElectron)(
  "measures a cold queue in a minimized window",
  async (ctx) => {
    const paint = await readDesktopPaint();
    if (paint.state === "cannot paint")
      ctx.skip(`the desktop cannot paint a window: ${paint.machine}`);
    const report = (await runInElectron({
      entry: fileURLToPath(
        import.meta
          .resolve("@zotlit/annotations/core/excerpt-image/queue-chromium.bench.ts"),
      ),
      name: "excerptQueueBenchmark",
      marker: "EXCERPT_QUEUE_BENCHMARK",
      minimized: true,
      timeoutMs: 120_000,
    })) as ChromiumQueueReport;
    expect(report.cold.totalMs).toBeLessThan(30_000);
    expect(report.throttledTimers.timerMs).toBeGreaterThanOrEqual(200);
    expect(report.throttledTimers.deadlineMs).toBeGreaterThanOrEqual(200);
    const serialized = `${JSON.stringify(report, null, 2)}\n`;
    const out = process.env.ZOTLIT_QUEUE_CHROMIUM_MEASUREMENTS_OUT;
    if (out) await writeFile(out, serialized, "utf8");
    else process.stdout.write(serialized);
  },
);
