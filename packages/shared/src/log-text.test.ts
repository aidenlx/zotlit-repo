import { Cause, Redacted } from "effect";
import { expect, it } from "vitest";

import { failureFacts, logText } from "./log-text.ts";

const WORD = "zqxprivate";

it("names each class, the SQLite code and the statement through a redacted cause, and no message", () => {
  const sqlite = Object.assign(new Error(`near "${WORD}"`), {
    name: "SqliteError",
    code: "SQLITE_CORRUPT",
  });
  const error = Object.assign(
    new Error(`failed for ${WORD}\n    at ${WORD} (file.ts:1:1)`),
    { name: "QueryError", text: "select ?", cause: Redacted.make(sqlite) },
  );
  const facts = failureFacts(Cause.fail(error));
  expect(facts).toMatchObject({
    errors: "QueryError < SqliteError SQLITE_CORRUPT",
    statement: "select ?",
  });
  expect(facts.stack).toMatch(/log-text\.test\.ts:\d+:\d+/u);
  expect(JSON.stringify([facts, failureFacts(error)])).not.toContain(WORD);
});

it("keeps no line of the message in the stack of an error with no cause", () => {
  const { stack } = failureFacts(
    new Error(`failed\n    at ${WORD} (file.ts:1:1)`),
  );
  expect(stack).toMatch(/log-text\.test\.ts:\d+:\d+/u);
  expect(stack).not.toContain(WORD);
});

it("keeps a release version, and no word of text as a version", () => {
  expect(logText("version", "2.3.0-beta.0")).toBe("2.3.0-beta.0");
  expect(logText("version", WORD)).toBe("<not a version>");
});

it("keeps a text of the named format, and no other text", () => {
  expect(logText("key", "ABCD2345g12")).toBe("ABCD2345g12");
  expect(logText("key", WORD)).toBe("<not a key>");
  expect(logText("route", `/users/5/items?q=${WORD}`)).toBe("<not a route>");
  expect(logText("origin", "http://localhost:9091/")).toBe(
    "http://localhost:9091/",
  );
  expect(logText("origin", `http://localhost/${WORD}`)).toBe("<not a origin>");
  expect(logText("database", `/storage/ABCD2345/${WORD}.pdf`)).toBe(
    "<not a database>",
  );
});

it("keeps each link of the Zotero menus, and no link that holds a word", () => {
  const menuLinks = [
    "open?item=1&source-id=7f3fc59e&paneType=split",
    "open-attachment?item=461&source-id=7f3fc59e&paneType=tab",
    "update?item=1&source-id=7f3fc59e&scope=metadata&paneType=window",
    "update-many?items=1%2C2%2C3&source-id=7f3fc59e&scope=metadata",
    "explore?item=1&source-id=7f3fc59e&annotation=ANNKEY23&paneType=tab",
    "update-all?source-id=7f3fc59e&library=42&collection=4U9G93LQ",
    "import-all-notes?source-id=7f3fc59e&collection=4U9G93LQ",
    "import-note?item=1&mode=child&source-id=7f3fc59e",
    "import-notes?items=1%2C2&mode=note&source-id=7f3fc59e",
  ].map((link) => `obsidian://zotlit/${link}`);
  expect(menuLinks.map((link) => logText("obsidianLink", link))).toEqual(
    menuLinks,
  );

  const keys = [
    "item",
    "items",
    "source-id",
    "library",
    "collection",
    "annotation",
    "mode",
    "scope",
    "paneType",
    "q",
  ];
  const wordLinks = [
    `obsidian://zotlit/${WORD}?item=1`,
    ...keys.map((key) => `obsidian://zotlit/open?item=1&${key}=${WORD}`),
  ];
  expect(wordLinks.map((link) => logText("obsidianLink", link))).toEqual(
    wordLinks.map(() => "<not a obsidianLink>"),
  );
});
