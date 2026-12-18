import type { Scope } from "effect";
import { Effect, Option, Result, Schema, SchemaGetter, Stream } from "effect";
import { Socket } from "effect/socket";

import { regex } from "@zotlit/config/regex";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import {
  MIN_RETRY_MS,
  RetryDelay,
  retryDelayMs,
} from "@zotlit/shared/retry-delay";

export const STREAM_ORIGIN = "wss://stream.zotero.org";

const optional = Schema.optionalKey;

const CreateSubscriptions = Schema.Struct({
  action: Schema.Literal("createSubscriptions"),
  subscriptions: Schema.NonEmptyArray(
    Schema.Struct({ apiKey: Schema.RedactedFromValue(Schema.String) }),
  ),
});

export const STREAM_RETRY_MS = {
  minimum: retryDelayMs(MIN_RETRY_MS),
  maximum: 600_000,
} as const;

const Connected = Schema.Struct({
  event: Schema.Literal("connected"),
  retryMs: Schema.Int.pipe(
    Schema.decodeTo(
      RetryDelay.check(Schema.isLessThanOrEqualTo(STREAM_RETRY_MS.maximum)),
      {
        decode: SchemaGetter.transform((ms) =>
          retryDelayMs(Math.min(STREAM_RETRY_MS.maximum, ms)),
        ),
        encode: SchemaGetter.passthrough(),
      },
    ),
  ),
}).pipe(Schema.encodeKeys({ retryMs: "retry" }));

const SubscriptionsCreated = Schema.Struct({
  event: Schema.Literal("subscriptionsCreated"),
  subscriptions: Schema.Array(
    Schema.Struct({
      apiKey: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
      topics: Schema.Array(Schema.String),
    }),
  ),
  errors: Schema.Array(
    Schema.Struct({
      apiKey: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
      topic: optional(Schema.String),
      error: Schema.String,
    }),
  ),
});

const TopicUpdated = Schema.Struct({
  event: Schema.Literal("topicUpdated"),
  topic: Schema.String,
  version: optional(Schema.Int),
});

const TopicAdded = Schema.Struct({
  event: Schema.Literal("topicAdded"),
  apiKey: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
  topic: Schema.String,
});

const TopicRemoved = Schema.Struct({
  event: Schema.Literal("topicRemoved"),
  apiKey: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
  topic: Schema.String,
});

const sendEvent = [
  "zotero-stream-server@fdf7e9f0:connections.js:518",
  "zotero-stream-server@fdf7e9f0:connections.js:522",
  "zotero-stream-server@fdf7e9f0:connections.js:525",
];

const events = {
  connected: {
    schema: Connected,
    source: [
      ...sendEvent,
      "zotero-stream-server@fdf7e9f0:server.js:123",
      "zotero-stream-server@fdf7e9f0:server.js:124",
      "zotero-stream-server@fdf7e9f0:server.js:129",
      "zotero-stream-server@fdf7e9f0:config/default.js:14",
    ],
  },
  subscriptionsCreated: {
    schema: SubscriptionsCreated,
    source: [
      ...sendEvent,
      "zotero-stream-server@fdf7e9f0:server.js:288",
      "zotero-stream-server@fdf7e9f0:server.js:305",
      "zotero-stream-server@fdf7e9f0:server.js:341",
      "zotero-stream-server@fdf7e9f0:server.js:347",
      "zotero-stream-server@fdf7e9f0:server.js:348",
      "zotero-stream-server@fdf7e9f0:server.js:349",
      "zotero-stream-server@fdf7e9f0:server.js:354",
      "zotero-stream-server@fdf7e9f0:server.js:355",
      "zotero-stream-server@fdf7e9f0:server.js:356",
      "zotero-stream-server@fdf7e9f0:server.js:357",
      "zotero-stream-server@fdf7e9f0:server.js:361",
    ],
  },
  topicUpdated: {
    schema: TopicUpdated,
    source: [
      ...sendEvent,
      "zotero-stream-server@fdf7e9f0:connections.js:85",
      "zotero-stream-server@fdf7e9f0:connections.js:92",
      "zotero-stream-server@fdf7e9f0:connections.js:94",
      "zotero-stream-server@fdf7e9f0:connections.js:97",
      "zotero-stream-server@fdf7e9f0:connections.js:99",
      "zotero-stream-server@fdf7e9f0:connections.js:100",
      "zotero-stream-server@fdf7e9f0:zotero_api.js:69",
      "zotero-stream-server@fdf7e9f0:zotero_api.js:70",
      "zotero-stream-server@fdf7e9f0:zotero_api.js:90",
      "zotero-stream-server@fdf7e9f0:config/default.js:22",
    ],
  },
  topicAdded: {
    schema: TopicAdded,
    source: [
      ...sendEvent,
      "zotero-stream-server@fdf7e9f0:connections.js:390",
      "zotero-stream-server@fdf7e9f0:connections.js:392",
      "zotero-stream-server@fdf7e9f0:connections.js:393",
      "zotero-stream-server@fdf7e9f0:server.js:332",
    ],
  },
  topicRemoved: {
    schema: TopicRemoved,
    source: [
      ...sendEvent,
      "zotero-stream-server@fdf7e9f0:connections.js:115",
      "zotero-stream-server@fdf7e9f0:connections.js:422",
      "zotero-stream-server@fdf7e9f0:connections.js:442",
      "zotero-stream-server@fdf7e9f0:connections.js:443",
      "zotero-stream-server@fdf7e9f0:connections.js:444",
    ],
  },
} as const;

export const StreamMessages = {
  createSubscriptions: {
    schema: CreateSubscriptions,
    source: [
      "zotero-stream-server@fdf7e9f0:server.js:176",
      "zotero-stream-server@fdf7e9f0:server.js:183",
      "zotero-stream-server@fdf7e9f0:server.js:221",
      "zotero-stream-server@fdf7e9f0:server.js:236",
      "zotero-stream-server@fdf7e9f0:server.js:243",
      "zotero-stream-server@fdf7e9f0:server.js:247",
      "zotero-stream-server@fdf7e9f0:server.js:319",
      "zotero-stream-server@fdf7e9f0:server.js:323",
    ],
  },
  ...events,
} as const;

export const StreamCommand = CreateSubscriptions;
export type StreamCommand = typeof StreamCommand.Type;

export const StreamEvent = Schema.Union([
  Connected,
  SubscriptionsCreated,
  TopicUpdated,
  TopicAdded,
  TopicRemoved,
]);
export type StreamEvent = typeof StreamEvent.Type;

export const StreamCloseReasons = {
  invalidKey: {
    codes: [4403, 4403],
    source: [
      "zotero-stream-server@fdf7e9f0:zotero_api.js:61",
      "zotero-stream-server@fdf7e9f0:zotero_api.js:62",
      "zotero-stream-server@fdf7e9f0:utils.js:75",
      "zotero-stream-server@fdf7e9f0:utils.js:76",
      "zotero-stream-server@fdf7e9f0:utils.js:95",
      "zotero-stream-server@fdf7e9f0:server.js:426",
    ],
  },
  rateLimited: {
    codes: [4429, 4429],
    source: [
      "zotero-stream-server@fdf7e9f0:server.js:90",
      "zotero-stream-server@fdf7e9f0:server.js:91",
      "zotero-stream-server@fdf7e9f0:server.js:244",
      "zotero-stream-server@fdf7e9f0:server.js:245",
      "zotero-stream-server@fdf7e9f0:utils.js:76",
    ],
  },
  refused: {
    codes: [4400, 4499],
    source: [
      "zotero-stream-server@fdf7e9f0:server.js:78",
      "zotero-stream-server@fdf7e9f0:server.js:172",
      "zotero-stream-server@fdf7e9f0:server.js:179",
      "zotero-stream-server@fdf7e9f0:server.js:193",
      "zotero-stream-server@fdf7e9f0:server.js:197",
      "zotero-stream-server@fdf7e9f0:server.js:213",
      "zotero-stream-server@fdf7e9f0:server.js:216",
      "zotero-stream-server@fdf7e9f0:server.js:270",
      "zotero-stream-server@fdf7e9f0:server.js:418",
      "zotero-stream-server@fdf7e9f0:zotero_api.js:64",
      "zotero-stream-server@fdf7e9f0:zotero_api.js:85",
      "zotero-stream-server@fdf7e9f0:utils.js:76",
    ],
  },
  dropped: {
    codes: [0, Number.MAX_SAFE_INTEGER],
    source: [
      "zotero-stream-server@fdf7e9f0:utils.js:73",
      "zotero-stream-server@fdf7e9f0:server.js:167",
      "zotero-stream-server@fdf7e9f0:server.js:454",
      "zotero-stream-server@fdf7e9f0:server.js:463",
      "zotero-stream-server@fdf7e9f0:connections.js:596",
    ],
  },
} as const;
export type StreamCloseReason = keyof typeof StreamCloseReasons;

const closeReasons = Object.keys(StreamCloseReasons) as StreamCloseReason[];

export class StreamClosed extends Schema.TaggedError<
  StreamClosed,
  { readonly brand: unique symbol }
>()("StreamClosed", {
  reason: Schema.Literals(closeReasons),
  code: Schema.optionalKey(Schema.UndefinedOr(Schema.Int)),
}) {}

export class InvalidStreamEvent extends Schema.TaggedError<
  InvalidStreamEvent,
  { readonly brand: unique symbol }
>()("InvalidStreamEvent", {
  event: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
}) {}

const closed = (error: Socket.SocketError) => {
  const code =
    error.reason._tag === "SocketCloseError" ? error.reason.code : undefined;
  const reason =
    closeReasons.find((name) => {
      const [from, to] = StreamCloseReasons[name].codes;
      return code !== undefined && code >= from && code <= to;
    }) ?? "dropped";
  return StreamClosed.make({ reason, code });
};

const parseFrame = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
);
const nameOf = Schema.decodeUnknownOption(
  Schema.Struct({ event: Schema.String }),
);
const decodeEvent = Schema.decodeUnknownOption(StreamEvent);

function readFrame(
  frame: string,
): Effect.Effect<Result.Result<StreamEvent, string>, InvalidStreamEvent> {
  const data = parseFrame(frame);
  const event = Option.getOrUndefined(
    Option.flatMap(data, (json) => nameOf(json)),
  )?.event;
  if (event !== undefined && !Object.hasOwn(events, event))
    return Effect.succeed(Result.fail(event));
  const decoded = Option.getOrUndefined(
    Option.flatMap(data, (json) => decodeEvent(json)),
  );
  return decoded === undefined
    ? Effect.fail(InvalidStreamEvent.make({ event }))
    : Effect.succeed(Result.succeed(decoded));
}

const encodeCommand = Schema.encodeEffect(Schema.fromJsonString(StreamCommand));

export interface StreamConnection {
  readonly events: Stream.Stream<
    StreamEvent,
    StreamClosed | InvalidStreamEvent
  >;
  readonly send: (command: StreamCommand) => Effect.Effect<void, StreamClosed>;
}

export const connectStream: Effect.Effect<
  StreamConnection,
  StreamClosed,
  Socket.WebSocketConstructor | Scope.Scope
> = Effect.gen(function* () {
  const open = yield* Socket.WebSocketConstructor;
  const socket = yield* Socket.fromWebSocket(
    Effect.acquireRelease(
      Effect.sync(() => open(STREAM_ORIGIN)),
      (ws) => Effect.sync(() => ws.close(1000)),
    ),
    { disableReconnects: true },
  );
  const pull = yield* Socket.readerString(socket).pipe(Effect.mapError(closed));
  const { write } = yield* socket.writer;
  return {
    events: Stream.fromPull(Effect.succeed(pull)).pipe(
      Stream.mapError(closed),
      Stream.filterMapEffect(readFrame),
    ),
    send: (command) =>
      encodeCommand(command).pipe(
        cannotFail("A StreamCommand always encodes to JSON"),
        Effect.flatMap(write),
        Effect.mapError(closed),
      ),
  };
});

const TOPIC = regex(
  "^/(?:users/(?<user>\\d+)(?:/publications)?|groups/(?<group>\\d+))$",
  "u",
);

export function topicLibrary(
  topic: string,
): { readonly type: "user" | "group"; readonly id: number } | undefined {
  const { user, group } = TOPIC.exec(topic)?.groups ?? {};
  const [userID, groupID] = [Number(user), Number(group)];
  if (Number.isSafeInteger(userID)) return { type: "user", id: userID };
  if (Number.isSafeInteger(groupID)) return { type: "group", id: groupID };
  return undefined;
}
