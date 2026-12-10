import { Option, Redacted } from "effect";
import { describe, expect, it } from "vitest";

import savedRecords from "./session-record.released.json" with { type: "json" };
import { storedSession } from "./session-record.ts";

describe("a session record in session-record.released.json", () => {
  it.each(savedRecords)(
    "still decodes: $savedBy",
    ({ savedBy, text, reads }) => {
      const session = storedSession(Redacted.make(text));

      expect(
        Option.isSome(session),
        `A session record that ${savedBy} saved no longer decodes, so each vault that holds it is signed out. Add a new field as an optional key, and keep the version and each existing key.`,
      ).toBe(true);
      const read = Option.getOrThrow(session);
      expect(
        {
          refreshToken: Redacted.value(read.refreshToken),
          idToken: Option.getOrNull(
            Option.map(read.idToken, (token) => Redacted.value(token)),
          ),
          issuer: read.issuer,
          unsettled: Option.getOrNull(read.unsettled),
        },
        `A session record that ${savedBy} saved decodes to other values. Keep each existing key and its meaning.`,
      ).toEqual(reads);
    },
  );
});
