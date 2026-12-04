import type { RequestListener, Server } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export function listenForUpdates(
  handler: RequestListener,
  options: { hostname: string; port: number },
  onListening: (info: AddressInfo) => void,
): Server {
  const server = createServer(handler);
  return server.listen(options.port, options.hostname, () => {
    onListening(server.address() as AddressInfo);
  });
}
