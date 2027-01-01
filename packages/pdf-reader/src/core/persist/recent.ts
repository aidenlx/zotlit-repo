import type { ReaderHost } from "#/core/host.ts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const RECENT_KEY = "recent-searches";
const KEPT_WORDS = 5;
const KEPT_PAPERS = 20;

const Recent = Schema.Array(
  Schema.Struct({
    fingerprint: Schema.String,
    words: Schema.Array(Schema.String),
  }),
);

const decodeRecent = Schema.decodeUnknownOption(Recent);

const stored = (host: Pick<ReaderHost, "storage">) =>
  Option.getOrElse(decodeRecent(host.storage.get(RECENT_KEY)), () => []);

export function readRecent(
  host: Pick<ReaderHost, "storage">,
  fingerprint: string,
): readonly string[] {
  return (
    stored(host).find((paper) => paper.fingerprint === fingerprint)?.words ?? []
  );
}

export function writeRecent(
  host: Pick<ReaderHost, "storage">,
  fingerprint: string,
  words: readonly string[],
): void {
  const others = stored(host).filter(
    (paper) => paper.fingerprint !== fingerprint,
  );
  host.storage.set(
    RECENT_KEY,
    (words.length > 0 ? [{ fingerprint, words }, ...others] : others).slice(
      0,
      KEPT_PAPERS,
    ),
  );
}

export const withRecent = (
  recent: readonly string[],
  words: string,
): readonly string[] =>
  [words, ...recent.filter((other) => other !== words)].slice(0, KEPT_WORDS);
