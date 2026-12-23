import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach } from "vitest";

import { inReader, screenshot } from "./ios-reader.ts";

import { e2eResultsDir } from "#results-dir.ts";

beforeEach(({ onTestFailed }) => {
  onTestFailed(async ({ task }) => {
    const path = join(e2eResultsDir(), task.name.replaceAll(/\W+/g, "-"));
    const saves = await Promise.allSettled([
      screenshot().then((png) => writeFile(`${path}.png`, png)),
      inReader(({ events }) => events, undefined).then((events) =>
        writeFile(`${path}.events.json`, JSON.stringify(events, null, 2)),
      ),
    ]);
    for (const save of saves)
      if (save.status === "rejected")
        console.error(`Evidence not saved: ${String(save.reason)}`);
  }, 60_000);
});
