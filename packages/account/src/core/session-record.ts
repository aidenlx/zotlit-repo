import { Effect, Option, Redacted, Schema } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";

export const SESSION_RECORD_VERSION = 1;

const SessionRecord = Schema.Struct({
  version: Schema.Literal(SESSION_RECORD_VERSION),
  refreshToken: Schema.NonEmptyString,
  issuer: Schema.String,
});

const RecordText = Schema.fromJsonString(SessionRecord);
const decodeRecord = Schema.decodeUnknownOption(RecordText);
const encodeRecord = Schema.encodeEffect(RecordText);

const RevocationList = Schema.Struct({
  version: Schema.Literal(SESSION_RECORD_VERSION),
  revocations: Schema.Array(
    Schema.Struct({
      refreshToken: Schema.NonEmptyString,
      issuer: Schema.String,
      endSession: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
});
const ListText = Schema.fromJsonString(RevocationList);
const decodeList = Schema.decodeUnknownOption(ListText);
const encodeList = Schema.encodeEffect(ListText);

export interface StoredSession {
  readonly refreshToken: Redacted.Redacted;
  readonly issuer: string;
}

export const storedSession = (
  text: Redacted.Redacted,
): Option.Option<StoredSession> =>
  Option.map(
    decodeRecord(Redacted.value(text)),
    ({ refreshToken, issuer }) => ({
      refreshToken: Redacted.make(refreshToken),
      issuer,
    }),
  );

export const sessionText = ({
  refreshToken,
  issuer,
}: StoredSession): Effect.Effect<Redacted.Redacted> =>
  encodeRecord({
    version: SESSION_RECORD_VERSION,
    refreshToken: Redacted.value(refreshToken),
    issuer,
  }).pipe(
    Effect.map((text) => Redacted.make(text)),
    cannotFail("A session record is a struct of JSON values"),
  );

export interface QueuedRevocation extends StoredSession {
  readonly endSession?: true;
}

export const revocationsOf = (
  text: Redacted.Redacted,
): readonly QueuedRevocation[] =>
  Option.match(decodeList(Redacted.value(text)), {
    onNone: () => [],
    onSome: ({ revocations }) =>
      revocations.map(({ refreshToken, ...rest }) => ({
        ...rest,
        refreshToken: Redacted.make(refreshToken),
      })),
  });

export const revocationsText = (
  revocations: readonly QueuedRevocation[],
): Effect.Effect<Redacted.Redacted> =>
  encodeList({
    version: SESSION_RECORD_VERSION,
    revocations: revocations.map(({ refreshToken, ...rest }) => ({
      ...rest,
      refreshToken: Redacted.value(refreshToken),
    })),
  }).pipe(
    Effect.map((text) => Redacted.make(text)),
    cannotFail("A revocation list is a struct of JSON values"),
  );
