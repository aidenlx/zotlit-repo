import { describe, expect, it } from "vitest";

import {
  androidWalkSocket,
  DEFAULT_SESSION_SOCKET,
  sessionSocket,
  WALK_SOCKET_ENV,
} from "./socket.ts";

describe("the walk session socket", () => {
  it("gives each worktree its own short socket path", () => {
    const one = androidWalkSocket("/Users/a/one");
    const two = androidWalkSocket("/Users/a/two");
    expect(one).not.toBe(two);
    expect(one).toMatch(/^\/tmp\/zotlit-walk-[0-9a-f]{12}\.sock$/);
  });

  it("uses the socket of the environment, or the desktop default", () => {
    expect(sessionSocket({})).toBe(DEFAULT_SESSION_SOCKET);
    expect(sessionSocket({ [WALK_SOCKET_ENV]: "/tmp/custom.sock" })).toBe(
      "/tmp/custom.sock",
    );
  });
});
