import { Deferred, Effect, Exit, Queue } from "effect";
import { Socket } from "effect/socket";

import type { StreamConnection } from "./stream.ts";
import { connectStream } from "./stream.ts";

type Listener = (event: Socket.WebSocketEvent) => void;

export interface MemoryWebSocket {
  readonly sent: (string | Uint8Array)[];
  readonly nextSent: Effect.Effect<string>;
  readonly closedByClient: () => boolean;
  readonly receive: (...frames: string[]) => void;
  readonly fail: () => void;
  readonly close: (code: number) => void;
}

function memoryWebSocket() {
  const listeners = new Map<string, Set<Listener>>();
  const sent: (string | Uint8Array)[] = [];
  const unread: string[] = [];
  const readers: Deferred.Deferred<string>[] = [];
  let closedByClient = false;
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
      closedByClient = true;
      ws.readyState = 3;
    },
    send(data) {
      sent.push(data);
      const reader = readers.shift();
      if (reader) Deferred.doneUnsafe(reader, Exit.succeed(String(data)));
      else unread.push(String(data));
    },
  };
  const socket: MemoryWebSocket = {
    sent,
    nextSent: Effect.suspend(() => {
      const frame = unread.shift();
      if (frame !== undefined) return Effect.succeed(frame);
      const reader = Deferred.makeUnsafe<string>();
      readers.push(reader);
      return Deferred.await(reader);
    }),
    closedByClient: () => closedByClient,
    receive: (...frames) => {
      for (const data of frames) emit("message", { type: "message", data });
    },
    fail: () => {
      ws.readyState = 3;
      emit("error", { type: "error" });
    },
    close: (code) => {
      ws.readyState = 3;
      emit("close", { type: "close", code, reason: "" });
    },
  };
  return { ws, socket };
}

export function memorySocket() {
  const urls: string[] = [];
  const { ws, socket } = memoryWebSocket();
  return {
    sent: socket.sent,
    urls,
    receive: socket.receive,
    fail: socket.fail,
    close: socket.close,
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

export const memoryStreamServer = Effect.gen(function* () {
  const opened = yield* Queue.unbounded<MemoryWebSocket>();
  const sockets: MemoryWebSocket[] = [];
  const urls: string[] = [];
  const open: Socket.WebSocketConstructor["Service"] = (url) => {
    const { ws, socket } = memoryWebSocket();
    urls.push(url);
    sockets.push(socket);
    Queue.offerUnsafe(opened, socket);
    return ws;
  };
  return { sockets, urls, open, nextSocket: Queue.take(opened) };
});
