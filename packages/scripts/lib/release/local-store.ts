import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { buffer } from "node:stream/consumers";

export async function startLocalStore(): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const files = new Map<string, Buffer>();
  const server = createServer((request, response) => {
    void (async () => {
      const path = request.url ?? "/";
      const file = files.get(path);
      if (request.method === "PUT") {
        const body = await buffer(request);
        if (!file) files.set(path, body);
        response.writeHead(file ? 412 : 201).end();
        return;
      }
      response.writeHead(file ? 200 : 404).end(file);
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
