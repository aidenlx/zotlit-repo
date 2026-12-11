import { Effect } from "effect";
import { Socket } from "effect/socket";

import type { StreamConnection } from "./stream.ts";
import { connectStream } from "./stream.ts";

type Listener = (event: Socket.WebSocketEvent) => void;

export function memorySocket() {
  const listeners = new Map<string, Set<Listener>>();
  const sent: (string | Uint8Array)[] = [];
  const urls: string[] = [];
  const emit = (type: string, event: Socket.WebSocketEvent) => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  const ws: Socket.WebSocketLike & { readyState: number } = {
    readyState: 1,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    close() {
      ws.readyState = 3;
    },
    send(data) {
      sent.push(data);
    },
  };
  return {
    sent,
    urls,
    receive: (...frames: string[]) => {
      for (const data of frames) emit("message", { type: "message", data });
    },
    fail: () => {
      ws.readyState = 3;
      emit("error", { type: "error" });
    },
    close: (code: number) => {
      ws.readyState = 3;
      emit("close", { type: "close", code, reason: "" });
    },
    connect: <A, E>(
      use: (connection: StreamConnection) => Effect.Effect<A, E>,
    ) =>
      connectStream.pipe(
        Effect.flatMap(use),
        Effect.scoped,
        Effect.provideService(Socket.WebSocketConstructor, (url) => {
          urls.push(url);
          return ws;
        }),
      ),
  };
}
