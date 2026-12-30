import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

import { pinnedFile } from "./pinned-file.ts";

const BODY = "the pinned bytes";
const SHA256 = createHash("sha256").update(BODY).digest("hex");

async function upstream(statuses: number[]) {
  const directory = mkdtempDisposableSync(join(tmpdir(), "zt-pinned-file-"));
  const server = createServer((_request, response) => {
    response.statusCode = statuses.shift() ?? 500;
    response.end(response.statusCode === 200 ? BODY : "busy");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/files/main.js`,
    options: { cache: directory.path, retryDelaysMs: [0] },
    [Symbol.dispose]: () => {
      server.close();
      directory[Symbol.dispose]();
    },
  };
}

it("downloads a file once, after a failed answer too, and again when the cached file changed", async () => {
  using source = await upstream([503, 200, 200]);
  const pin = { url: source.url, sha256: SHA256 };

  const path = await pinnedFile(pin, source.options);
  assert.equal(readFileSync(path, "utf8"), BODY);
  assert.equal(await pinnedFile(pin, source.options), path);

  writeFileSync(path, "a hand edit");
  await pinnedFile(pin, source.options);
  assert.equal(readFileSync(path, "utf8"), BODY);
});

it("refuses a file whose SHA-256 is not the pin", async () => {
  using source = await upstream([200]);
  const sha256 = "0".repeat(64);

  await assert.rejects(
    pinnedFile({ url: source.url, sha256 }, source.options),
    {
      message: `${source.url} has the SHA-256 ${SHA256}, and its pin is ${sha256}.`,
    },
  );
});

it("names the URL and the cache path when the download fails", async () => {
  using source = await upstream([]);
  const path = join(source.options.cache, SHA256, "main.js");

  await assert.rejects(
    pinnedFile({ url: source.url, sha256: SHA256 }, source.options),
    {
      message: `Cannot download ${source.url}, and ${path} does not hold it. Connect to the network and run the command again.`,
    },
  );
});
