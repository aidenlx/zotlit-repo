import type { Buffer } from "node:buffer";
import type { IncomingMessage, ServerResponse } from "node:http";

export function drainAfterResponse(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): void {
  if (incoming.method === "GET" || incoming.method === "HEAD") return;
  outgoing.once("close", () => {
    if (incoming.readableEnded) return;
    setImmediate(() => {
      if (!incoming.readableEnded) setImmediate(() => drain(incoming));
    });
  });
}

function drain(incoming: IncomingMessage): void {
  if (incoming.destroyed || incoming.readableEnded) return;
  let bytes = 0;
  const close = () => {
    cleanup();
    incoming.socket.destroySoon();
  };
  const deadline = AbortSignal.timeout(500);
  deadline.addEventListener("abort", close);
  const count = (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > 64 * 1024 * 1024) close();
  };
  function cleanup() {
    deadline.removeEventListener("abort", close);
    incoming.off("data", count);
    incoming.off("end", cleanup);
    incoming.off("error", cleanup);
    incoming.off("close", cleanup);
  }
  incoming.on("data", count);
  incoming.once("end", cleanup);
  incoming.once("error", cleanup);
  incoming.once("close", cleanup);
  incoming.resume();
}
