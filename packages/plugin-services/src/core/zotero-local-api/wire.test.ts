import { expect, it } from "vitest";

import { classifyReply, readCreateResult } from "./wire.ts";

import {
  createAccepted,
  createRefused,
  notFound,
  patchedItemGone,
  serverChanged,
  staleVersion,
  staleVersionPatch,
  writeTokenUsed,
} from "#obsidian/zotero-local-api/__fixtures__.ts";

const containing = (text: string): unknown => expect.stringContaining(text);

const EXPECTED = { parentKey: "RGRPDF24", type: "highlight" } as const;

const MADE = {
  key: "MADE2345",
  version: 42,
  type: "highlight",
  text: "Identify Your Message",
  color: "#2ea8e5",
  pageLabel: "1",
  sortIndex: "00000|002041|00170",
  position: { pageIndex: 0, rects: [[265.833, 611.202, 374.503, 620.019]] },
};

async function body(answer: Response): Promise<string> {
  return await answer.text();
}

it("answers the complete Annotation Zotero created", async () => {
  const result = readCreateResult(await body(createAccepted(MADE)), EXPECTED);

  expect(result).toMatchObject({
    value: {
      key: "MADE2345",
      parentKey: "RGRPDF24",
      type: "highlight",
      color: "#2ea8e5",
      version: 42,
    },
  });
});

it("fails the create on any entry Zotero refused, even under a 200", async () => {
  const result = readCreateResult(
    await body(createRefused(400, "Invalid annotationSortIndex")),
    EXPECTED,
  );

  expect(result).toEqual({
    failure: {
      kind: "invalid-response",
      issue: "create refused: 400 Invalid annotationSortIndex",
    },
  });
});

it("refuses an answer whose key is not the one it says it created", async () => {
  const mismatched = JSON.stringify({
    successful: {
      0: {
        key: "OTHR2345",
        data: {
          key: "OTHR2345",
          parentItem: "RGRPDF24",
          annotationType: "highlight",
        },
      },
    },
    success: { 0: "MADE2345" },
    failed: {},
  });

  expect(readCreateResult(mismatched, EXPECTED)).toMatchObject({
    failure: { kind: "invalid-response" },
  });
});

it("refuses an answer whose key is not a Zotero key", async () => {
  const result = readCreateResult(
    await body(createAccepted({ ...MADE, key: "MOOD2345" })),
    EXPECTED,
  );

  expect(result).toMatchObject({ failure: { kind: "invalid-response" } });
});

it("refuses an answer that hangs the Annotation from another Attachment", async () => {
  const result = readCreateResult(
    await body(createAccepted(MADE, { parentItem: "OTHERPDF" })),
    EXPECTED,
  );

  expect(result).toMatchObject({
    failure: {
      kind: "invalid-response",
      issue: containing("OTHERPDF"),
    },
  });
});

it("refuses an answer of another type than the one asked for", async () => {
  const result = readCreateResult(
    await body(createAccepted({ ...MADE, type: "underline" })),
    EXPECTED,
  );

  expect(result).toMatchObject({
    failure: {
      kind: "invalid-response",
      issue: containing("underline"),
    },
  });
});

it("refuses an answer that named no object at all", () => {
  const empty = JSON.stringify({ successful: {}, success: {}, failed: {} });

  expect(readCreateResult(empty, EXPECTED)).toEqual({
    failure: { kind: "invalid-response", issue: "create answered no object" },
  });
});

it("names the field when the answer is not the shape this client reads", () => {
  expect(readCreateResult("{}", EXPECTED)).toMatchObject({
    failure: {
      kind: "invalid-response",
      issue: containing("create result:"),
    },
  });
});

const SERVER_ID = "XmplSrv00Id1";

async function classify(answer: Response) {
  return classifyReply(
    {
      status: answer.status,
      headers: answer.headers,
      text: await answer.text(),
    },
    SERVER_ID,
  );
}

it("classifies each 412 by its body: a server, a spent token, a moved object", async () => {
  expect(await classify(serverChanged())).toEqual({ kind: "server-changed" });
  expect(await classify(writeTokenUsed())).toEqual({
    kind: "write-token-used",
  });
  expect(await classify(staleVersion())).toEqual({ kind: "conflict" });
  expect(await classify(staleVersionPatch())).toEqual({ kind: "conflict" });
});

it("classifies a 404 as the object being gone, not as an unreadable answer", async () => {
  expect(await classify(notFound())).toEqual({ kind: "not-found" });
});

it("classifies the 400 of a PATCH to an item Zotero erased as the object being gone", async () => {
  expect(await classify(patchedItemGone())).toEqual({ kind: "not-found" });
});
