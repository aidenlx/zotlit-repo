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
