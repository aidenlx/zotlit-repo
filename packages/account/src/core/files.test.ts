import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect } from "effect";

import type { AttachmentFile } from "@zotlit/cloud-contract";

import { locateFile } from "./files.ts";

const KEY = "ABCD2345";

const nameOf = (stored: string) =>
  Effect.map(
    locateFile(KEY, (id) =>
      Effect.succeed({
        object: "file",
        id,
        url: "https://r2.example/raw",
        expires_at: DateTime.toDateUtc(DateTime.makeUnsafe(0)),
        size: 1,
        md5: "0".repeat(32),
        name: stored,
      } satisfies AttachmentFile),
    ),
    (location) =>
      location.kind === "located" ? location.file.name : location.reason.kind,
  );

describe("the name of a located file", () => {
  it.effect(
    "keeps the base name of the stored name, and gives the attachment key when no base name is left",
    () =>
      Effect.gen(function* () {
        const stored = [
          "Paper.pdf",
          "storage/../Paper.pdf",
          "C:\\Users\\ada\\Paper.pdf",
          "/",
          "\\",
          ".",
          "..",
          "a/..",
          "a/",
          "",
          ".pdf",
          "a/.Paper.pdf",
          "a/.bad ext!",
        ];

        const names = yield* Effect.forEach(stored, (name) => nameOf(name), {
          concurrency: 1,
        });

        assert.deepStrictEqual(
          Object.fromEntries(stored.map((name, index) => [name, names[index]])),
          {
            "Paper.pdf": "Paper.pdf",
            "storage/../Paper.pdf": "Paper.pdf",
            "C:\\Users\\ada\\Paper.pdf": "Paper.pdf",
            "/": KEY,
            "\\": KEY,
            ".": KEY,
            "..": KEY,
            "a/..": KEY,
            "a/": KEY,
            "": KEY,
            ".pdf": `${KEY}.pdf`,
            "a/.Paper.pdf": `${KEY}.pdf`,
            "a/.bad ext!": KEY,
          },
        );
      }),
  );
});
