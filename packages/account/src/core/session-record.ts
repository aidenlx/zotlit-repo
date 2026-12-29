import { Effect, Option, Redacted, Schema } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";

export const SESSION_RECORD_VERSION = 1;

const SessionRecord = Schema.Struct({
  version: Schema.Literal(SESSION_RECORD_VERSION),
  refreshToken: Schema.RedactedFromValue(Schema.NonEmptyString),
  idToken: Schema.optionalKey(Schema.RedactedFromValue(Schema.NonEmptyString)),
  issuer: Schema.String,
  unsettled: Schema.optionalKey(Schema.Struct({ firstSentAt: Schema.Finite })),
});

const RecordText = Schema.fromJsonString(SessionRecord);
const decodeRecord = Schema.decodeUnknownOption(RecordText);
const encodeRecord = Schema.encodeEffect(RecordText);

export const SessionEnd = Schema.Literals([
  "endedByReuse",
  "endedBySignOut",
  "endedByPassword",
  "endedByServer",
]);
export type SessionEnd = typeof SessionEnd.Type;

const EndRecord = Schema.Struct({
  version: Schema.Literal(SESSION_RECORD_VERSION),
  ended: SessionEnd,
});
const EndText = Schema.fromJsonString(EndRecord);
const decodeEnd = Schema.decodeUnknownOption(EndText);
const encodeEnd = Schema.encodeEffect(EndText);

const RevocationList = Schema.Struct({
  version: Schema.Literal(SESSION_RECORD_VERSION),
  revocations: Schema.Array(
    Schema.Struct({
      refreshToken: Schema.RedactedFromValue(Schema.NonEmptyString),
      issuer: Schema.String,
    }),
  ),
});
const ListText = Schema.fromJsonString(RevocationList);
const decodeList = Schema.decodeUnknownOption(ListText);
const encodeList = Schema.encodeEffect(ListText);

export interface Revocation {
  readonly refreshToken: Redacted.Redacted;
  readonly issuer: string;
}

export interface Unsettled {
  readonly firstSentAt: number;
}

export interface StoredSession extends Revocation {
  readonly idToken: Option.Option<Redacted.Redacted>;
  readonly unsettled: Option.Option<Unsettled>;
}

export const storedSession = (
  text: Redacted.Redacted,
): Option.Option<StoredSession> =>
  Option.map(decodeRecord(Redacted.value(text)), (record) => ({
    refreshToken: record.refreshToken,
    idToken: Option.fromUndefinedOr(record.idToken),
    issuer: record.issuer,
    unsettled: Option.fromUndefinedOr(record.unsettled),
  }));

export const sessionText = ({
  refreshToken,
  idToken,
  issuer,
  unsettled,
}: StoredSession): Effect.Effect<Redacted.Redacted> =>
  encodeRecord({
    version: SESSION_RECORD_VERSION,
    refreshToken,
    ...Option.match(idToken, {
      onNone: () => ({}),
      onSome: (token) => ({ idToken: token }),
    }),
    issuer,
    ...Option.match(unsettled, {
      onNone: () => ({}),
      onSome: ({ firstSentAt }) => ({ unsettled: { firstSentAt } }),
    }),
  }).pipe(
    Effect.map((text) => Redacted.make(text)),
    cannotFail("A session record is a struct of JSON values"),
  );

export const storedEnd = (text: Redacted.Redacted): Option.Option<SessionEnd> =>
  Option.map(decodeEnd(Redacted.value(text)), ({ ended }) => ended);

export const endText = (ended: SessionEnd): Effect.Effect<Redacted.Redacted> =>
  encodeEnd({ version: SESSION_RECORD_VERSION, ended }).pipe(
    Effect.map((text) => Redacted.make(text)),
    cannotFail("The end of a session is a struct of JSON values"),
  );

export const revocationsOf = (text: Redacted.Redacted): readonly Revocation[] =>
  Option.match(decodeList(Redacted.value(text)), {
    onNone: () => [],
    onSome: ({ revocations }) => revocations,
  });

export const revocationsText = (
  revocations: readonly Revocation[],
): Effect.Effect<Redacted.Redacted> =>
  encodeList({
    version: SESSION_RECORD_VERSION,
    revocations,
  }).pipe(
    Effect.map((text) => Redacted.make(text)),
    cannotFail("A revocation list is a struct of JSON values"),
  );
