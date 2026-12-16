import { createHash } from "node:crypto";
import { resolve } from "node:path";

export const WALK_SOCKET_ENV = "ZOTLIT_WALK_SOCKET";
export const DEFAULT_SESSION_SOCKET = "/tmp/zotlit-walk.sock";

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
