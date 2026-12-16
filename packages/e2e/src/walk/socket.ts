import { createHash } from "node:crypto";
import { connect } from "node:net";
import { resolve } from "node:path";

import type { Reply, Request } from "./session.ts";

export const WALK_SOCKET_ENV = "ZOTLIT_WALK_SOCKET";
export const DEFAULT_SESSION_SOCKET = "/tmp/zotlit-walk.sock";
export const EXIT_SESSION_GONE = 77;

export function androidWalkSocket(worktree: string): string {
  const hash = createHash("sha256")
    .update(resolve(worktree))
    .digest("hex")
    .slice(0, 12);
  return `/tmp/zotlit-walk-${hash}.sock`;
}

export function sessionSocket(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const socket = env[WALK_SOCKET_ENV];
  return socket === undefined || socket === ""
    ? DEFAULT_SESSION_SOCKET
    : socket;
}

export class SocketGoneError extends Error {
  readonly code: string;
  constructor(error: NodeJS.ErrnoException) {
    super(`The walk session socket is gone: ${error.code ?? error.message}`, {
      cause: error,
    });
    this.name = "SocketGoneError";
    this.code = error.code ?? "";
  }
}

function isGoneCode(code: string | undefined): boolean {
  return code === "ECONNREFUSED" || code === "ENOENT";
}

export function requestSocket(
  socketPath: string,
  request: Request,
  timeoutMs?: number,
): Promise<Reply> {
  return new Promise((resolveRequest, reject) => {
    const socket = connect(socketPath);
    const chunks: Buffer[] = [];
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            socket.destroy();
            reject(
              new Error(`The walk session at ${socketPath} did not answer`),
            );
          }, timeoutMs);
    socket.on("error", (error: NodeJS.ErrnoException) => {
      if (timer !== undefined) clearTimeout(timer);
      reject(isGoneCode(error.code) ? new SocketGoneError(error) : error);
    });
    socket.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    socket.on("end", () => {
      if (timer !== undefined) clearTimeout(timer);
      try {
        resolveRequest(JSON.parse(Buffer.concat(chunks).toString()) as Reply);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    socket.write(`${JSON.stringify(request)}\n`);
  });
}
