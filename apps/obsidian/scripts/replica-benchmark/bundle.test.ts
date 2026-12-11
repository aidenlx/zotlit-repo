import { execFile } from "node:child_process";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

import { benchmarkBundle } from "./bundle.ts";

it("emits a benchmark module that loads with no free build-time global", async () => {
  const emitted: string[] = [];
  const load = benchmarkBundle(resolve(import.meta.dirname, "../..")).load as (
    this: unknown,
    id: string,
  ) => Promise<string>;
  await load.call(
    {
      addWatchFile: () => undefined,
      emitFile: ({ source }: { source: string }) => emitted.push(source),
      error: (message: string) => {
        throw new Error(message);
      },
    },
    "\0virtual:replica-benchmark-digest",
  );
  await using dir = await mkdtempDisposable(join(tmpdir(), "zt-bench-"));
  const module = join(dir.path, "benchmark.mjs");
  await writeFile(module, emitted.join(""));
  await expect(
    promisify(execFile)(process.execPath, [module]),
  ).resolves.toMatchObject({ stderr: "" });
});
