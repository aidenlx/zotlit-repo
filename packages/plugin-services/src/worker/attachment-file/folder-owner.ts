import { Effect, FiberSet, Layer, Random, Schema } from "effect";
import type { RpcMessage } from "effect/rpc";
import { RpcServer } from "effect/rpc";

import { storeFailed } from "./file-store.ts";
import { layerAttachmentStoreHandlers } from "./handlers.ts";
import type { StoreFolder } from "./layout.ts";
import {
  AttachmentStoreRpc,
  FileIdentitySchema,
  invalidationChannel,
} from "./rpc.ts";
import type { StoreFailed } from "./store.ts";

type Request = RpcMessage.RequestEncoded;
type Response = RpcMessage.FromServerEncoded;
type Message =
  | { kind: "ask"; from: number }
  | { kind: "ready"; from: number; to?: number }
  | {
      kind: "call";
      from: number;
      to: number;
      request: RpcMessage.FromClientEncoded;
    }
  | { kind: "reply"; from: number; to: number; response: Response };

const filePayload = Schema.is(Schema.Struct({ file: FileIdentitySchema }));

function lock(name: string, mode: LockMode) {
  return Effect.callback<() => void, StoreFailed>((resume, signal) => {
    const held = Promise.withResolvers<void>();
    navigator.locks
      .request(name, { mode, signal }, () => {
        resume(Effect.succeed(held.resolve));
        return held.promise;
      })
      .catch((error: unknown) => resume(Effect.fail(storeFailed(error))));
    return Effect.sync(held.resolve);
  });
}

const failure = (request: Request, message: string): Response => ({
  _tag: "Exit",
  requestId: request.id,
  exit: {
    _tag: "Failure",
    cause: [{ _tag: "Fail", error: { _tag: "StoreFailed", message } }],
  },
});

// A remote reader keeps its pin when the owner exits. The browser releases
// the pin if the reader itself exits without sending Close.
function readers(prefix: string) {
  const open = new Map<string, Array<() => void>>();
  const release = (md5: string) => {
    const uses = open.get(md5);
    const end = uses?.pop();
    if (uses?.length === 0) open.delete(md5);
    end?.();
    return end !== undefined;
  };
  return {
    release,
    close: Effect.sync(() => {
      for (const uses of open.values()) for (const end of uses) end();
    }),
    acquire: (md5: string) =>
      Effect.map(lock(prefix + md5, "shared"), (end) => {
        const uses = open.get(md5) ?? [];
        uses.push(end);
        open.set(md5, uses);
      }),
    active: Effect.tryPromise({
      try: async () => {
        const { held } = await navigator.locks.query();
        return new Set(
          held?.flatMap(({ name }) =>
            name?.startsWith(prefix) ? [name.slice(prefix.length)] : [],
          ),
        );
      },
      catch: storeFailed,
    }),
  };
}

export const serveFolder = Effect.fnUntraced(function* (
  name: string,
  folder: StoreFolder,
) {
  const host = yield* RpcServer.Protocol;
  const id = yield* Random.nextIntBetween(1, Number.MAX_SAFE_INTEGER);
  const channel = yield* Effect.acquireRelease(
    Effect.sync(() => new BroadcastChannel(name)),
    (channel) => Effect.sync(() => channel.close()),
  );
  const send = (message: Message) => channel.postMessage(message);
  const pins = readers(`${name}:open:`);
  yield* Effect.addFinalizer(() => pins.close);
  const run = yield* FiberSet.makeRuntime<never>();
  const localClientId = 0;
  const awaitingOwner = new Map<Request["id"], Request>();
  const awaitingReply = new Map<Request["id"], Request>();
  let owner: number | undefined;
  let unavailable: StoreFailed | undefined;

  const reply = (request: Request, response: Response) => {
    if (
      request.tag === "Open" &&
      filePayload(request.payload) &&
      (response._tag !== "Exit" || response.exit._tag === "Failure")
    )
      pins.release(request.payload.file.md5);
    return host.send(localClientId, response);
  };

  const protocol = yield* RpcServer.Protocol.make(
    Effect.fnUntraced(function* (dispatch) {
      const forward = (to: number, request: RpcMessage.FromClientEncoded) => {
        if (to === id) {
          if (
            request._tag === "Request" &&
            request.tag === "Open" &&
            filePayload(request.payload)
          )
            pins.release(request.payload.file.md5);
          return dispatch(localClientId, request);
        }
        if (request._tag === "Request") awaitingReply.set(request.id, request);
        send({ kind: "call", from: id, to, request });
        return Effect.void;
      };

      const ready = (next: number) => {
        if (owner === id) return;
        if (owner !== next) {
          for (const request of awaitingReply.values())
            run(
              reply(
                request,
                failure(
                  request,
                  "The attachment store worker stopped during the request",
                ),
              ),
            );
          awaitingReply.clear();
          owner = next;
        }
        for (const request of awaitingOwner.values())
          run(forward(next, request));
        awaitingOwner.clear();
      };
      channel.onmessage = ({ data }: MessageEvent<Message>) => {
        if ("to" in data && data.to !== id) return;
        switch (data.kind) {
          case "ask":
            if (owner === id) send({ kind: "ready", from: id, to: data.from });
            break;
          case "ready":
            ready(data.from);
            break;
          case "call": {
            if (owner !== id) return;
            run(dispatch(data.from, data.request));
            break;
          }
          case "reply": {
            if (data.from !== owner || data.response._tag !== "Exit") return;
            const request = awaitingReply.get(data.response.requestId);
            if (!request) return;
            awaitingReply.delete(request.id);
            run(reply(request, data.response));
            break;
          }
        }
      };

      const receive = Effect.fnUntraced(function* (
        _client: number,
        request: RpcMessage.FromClientEncoded,
      ) {
        if (unavailable && request._tag === "Request")
          return yield* host.send(
            localClientId,
            failure(request, unavailable.message),
          );
        if (
          request._tag === "Request" &&
          (request.tag === "Open" || request.tag === "Close") &&
          filePayload(request.payload)
        ) {
          const { md5 } = request.payload.file;
          if (request.tag === "Close" && pins.release(md5))
            return yield* host.send(localClientId, {
              _tag: "Exit",
              requestId: request.id,
              exit: { _tag: "Success", value: null },
            });
          if (request.tag === "Open" && owner !== id) {
            const result = yield* Effect.result(pins.acquire(md5));
            if (result._tag === "Failure")
              return yield* host.send(
                localClientId,
                failure(request, result.failure.message),
              );
            if (owner === id) pins.release(md5);
          }
        }
        if (owner === id) return yield* dispatch(localClientId, request);
        if (request._tag === "Request") {
          awaitingOwner.set(request.id, request);
          if (awaitingOwner.size === 1) send({ kind: "ask", from: id });
        } else if (request._tag === "Interrupt") {
          const queued = awaitingOwner.get(request.requestId);
          if (queued) {
            awaitingOwner.delete(request.requestId);
            return yield* reply(
              queued,
              failure(queued, "The request was interrupted"),
            );
          }
          if (owner !== undefined && awaitingReply.has(request.requestId))
            yield* forward(owner, request);
        }
      });

      yield* Effect.forkScoped(host.run(receive));
      const acquired = yield* Effect.result(
        Effect.acquireRelease(
          lock(name, "exclusive"),
          (release) => Effect.sync(release),
          { interruptible: true },
        ),
      );
      if (acquired._tag === "Failure") {
        unavailable = acquired.failure;
        for (const request of awaitingOwner.values())
          run(reply(request, failure(request, unavailable.message)));
        awaitingOwner.clear();
        return yield* Effect.never;
      }
      ready(id);
      send({ kind: "ready", from: id });
      return {
        ...host,
        send: (
          client: number,
          response: Response,
          transfers?: ReadonlyArray<Transferable>,
        ) =>
          client === localClientId
            ? host.send(client, response, transfers)
            : Effect.sync(() =>
                send({ kind: "reply", from: id, to: client, response }),
              ),
      };
    }),
  );
  const invalidations = yield* Effect.acquireRelease(
    Effect.sync(() => invalidationChannel(name)),
    (channel) => Effect.sync(() => channel.close()),
  );
  const handlers = yield* Layer.build(
    layerAttachmentStoreHandlers(folder, pins.active, ({ md5, size }, check) =>
      invalidations.postMessage({ md5, size, check }),
    ),
  );
  return yield* RpcServer.make(AttachmentStoreRpc, {
    disableTracing: true,
  }).pipe(
    Effect.provideService(RpcServer.Protocol, protocol),
    Effect.provideContext(handlers),
  );
}, Effect.scoped);
