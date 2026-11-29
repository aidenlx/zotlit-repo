import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { Driver } from "./driver.ts";
import type { Running } from "./instance.ts";

type Body = (driver: Driver) => Promise<unknown>;
const AsyncFunction = Object.getPrototypeOf(async () => undefined)
  .constructor as new (name: string, body: string) => Body;

export async function serveInstance(
  run: Running,
  announce: (port: number) => void,
): Promise<void> {
  const driver = new Driver(run);
  await driver.inject();
  const { promise: done, resolve: quit } = Promise.withResolvers<void>();
  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const part of request) chunks.push(part as Buffer);
    const body = Buffer.concat(chunks).toString();
    try {
      if (request.url === "/quit") {
        response.end("bye");
        quit();
        return;
      }
      if (request.url === "/shot") {
        response.setHeader("content-type", "image/png");
        response.end(await driver.screenshot());
        return;
      }
      const value =
        request.url === "/run"
          ? await new AsyncFunction("driver", body)(driver)
          : await run.ev(body);
      response.end(JSON.stringify(value, null, 1) ?? "undefined");
    } catch (error) {
      response.statusCode = 500;
      response.end(String((error as Error).stack ?? error));
    }
  };
  const server = createServer(
    (request, response) => void handle(request, response),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  announce((server.address() as AddressInfo).port);
  await done;
  server.close();
}
