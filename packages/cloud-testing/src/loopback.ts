import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";

const LOOPBACK = "127.0.0.1";

export interface Connection {
  readonly lose: () => void;
}

export type Handler = (
  request: Request,
  connection: Connection,
) => Promise<Response>;

export interface LoopbackServer {
  readonly origin: string;
  readonly handle: (handler: Handler) => void;
  readonly close: () => Promise<void>;
  readonly reopen: () => Promise<void>;
}

export async function listen(): Promise<LoopbackServer> {
  let handler: Handler = () =>
    Promise.resolve(new Response(null, { status: 503 }));
  const {
    promise: listening,
    resolve,
    reject,
  } = Promise.withResolvers<AddressInfo>();
  const server = serve(
    {
      fetch: (request, { outgoing }) =>
        handler(request, { lose: () => outgoing.destroy() }),
      port: 0,
      hostname: LOOPBACK,
    },
    resolve,
  );
  server.once("error", reject);
  const address = await listening;
  let open = true;
  return {
    origin: `http://${LOOPBACK}:${address.port}`,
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
