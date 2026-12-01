import { execFile } from "node:child_process";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";

const SCRIPT = join(
  import.meta.dirname,
  "../../../.github/scripts/download-gz.sh",
);

it("downloads again after a status that curl does not call transient", async () => {
  using workspace = mkdtempDisposableSync(join(tmpdir(), "zt-download-gz-"));
  const statuses = [618, 200];
  const server = createServer((_request, response) => {
    const status = statuses.shift() ?? 500;
    response.statusCode = status;
    response.end(status === 200 ? gzipSync("archive") : "busy");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const target = join(workspace.path, "obsidian.asar");

    await promisify(execFile)(
      "bash",
      [SCRIPT, `http://127.0.0.1:${port}/obsidian.asar.gz`, target],
      { env: { ...process.env, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" } },
    );

    expect(readFileSync(target, "utf8")).toBe("archive");
    expect(statuses).toEqual([]);
  } finally {
    server.close();
  }
});
