import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";

import { waitForFile } from "./public-release.ts";

async function serve(statuses: number[]) {
  const server = createServer((_, response) => {
    response.statusCode =
      statuses.length > 1 ? statuses.shift()! : statuses[0]!;
    response.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/manifest.json`,
    [Symbol.dispose]: () => void server.close(),
  };
}

it("waits until the release serves its file", async () => {
  using release = await serve([404, 404, 200]);

  await waitForFile(release.url, { attempts: 3, everyMs: 1, stopped: "" });
});

it("stops at the limit, with the answer and what to do", async () => {
  using release = await serve([404]);

  await expect(
    waitForFile(release.url, {
      attempts: 2,
      everyMs: 1,
      stopped: "Re-run the job.",
    }),
  ).rejects.toThrow(/answers HTTP 404\. Re-run the job\./);
});
