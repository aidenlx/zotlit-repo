import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";

const LOOPBACK = "127.0.0.1";

export interface LoopbackServer {
  readonly origin: string;
  readonly handle: (handler: (request: Request) => Promise<Response>) => void;
  readonly close: () => Promise<void>;
}

export async function listen(): Promise<LoopbackServer> {
  let handler = (_request: Request): Promise<Response> =>
    Promise.resolve(new Response(null, { status: 503 }));
  const {
    promise: listening,
    resolve,
    reject,
  } = Promise.withResolvers<AddressInfo>();
  const server = serve(
    { fetch: (request) => handler(request), port: 0, hostname: LOOPBACK },
    resolve,
  );
  server.once("error", reject);
  const address = await listening;
  return {
    origin: `http://${LOOPBACK}:${address.port}`,
    handle: (next) => {
      handler = next;
    },
    close: () => {
      const closed = Promise.withResolvers<void>();
      server.close((error) =>
        error ? closed.reject(error) : closed.resolve(),
      );
      if ("closeAllConnections" in server) server.closeAllConnections();
      return closed.promise;
    },
  };
}
