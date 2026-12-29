import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";

const LOOPBACK = "127.0.0.1";

export interface LoopbackServer {
  readonly origin: string;
  readonly handle: (handler: (request: Request) => Promise<Response>) => void;
  readonly close: () => Promise<void>;
  readonly reopen: () => Promise<void>;
}

export async function listen(fixedOrigin?: string): Promise<LoopbackServer> {
  let handler = (_request: Request): Promise<Response> =>
    Promise.resolve(new Response(null, { status: 503 }));
  const {
    promise: listening,
    resolve,
    reject,
  } = Promise.withResolvers<AddressInfo>();
  const server = serve(
    {
      fetch: (request) => handler(request),
      port: fixedOrigin === undefined ? 0 : Number(new URL(fixedOrigin).port),
      hostname: LOOPBACK,
    },
    resolve,
  );
  server.once("error", reject);
  const address = await listening;
  let open = true;
  return {
    origin: fixedOrigin ?? `http://${LOOPBACK}:${address.port}`,
    handle: (next) => {
      handler = next;
    },
    close: () => {
      if (!open) return Promise.resolve();
      open = false;
      const closed = Promise.withResolvers<void>();
      server.close((error) =>
        error ? closed.reject(error) : closed.resolve(),
      );
      if ("closeAllConnections" in server) server.closeAllConnections();
      return closed.promise;
    },
    reopen: () => {
      if (open) return Promise.resolve();
      const reopened = Promise.withResolvers<void>();
      server.once("error", reopened.reject);
      server.listen(address.port, LOOPBACK, () => {
        server.off("error", reopened.reject);
        open = true;
        reopened.resolve();
      });
      return reopened.promise;
    },
  };
}
