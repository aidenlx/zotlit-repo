import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import {
  accountUserID,
  itemQueryStatement,
  keyedReads,
  matchRowId,
  noDomainCast,
  privateDomainMap,
} from "./oxlint-plugin-db.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};
const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

const DOMAIN = "/repo/packages/db/src/lib/zt-attach.ts";
const QUERY = "/repo/packages/db/src/queries/attachments.ts";

tester.run("private-domain-map", privateDomainMap, {
  valid: [
    {
      code: 'const LINK_MODE = { 0: "imported_file", 1: "imported_url" } as const;',
      filename: DOMAIN,
    },
    { code: 'export const LABELS = { a: "A" } as const;', filename: QUERY },
    { code: "const empty = {};", filename: QUERY },
  ],
  invalid: [
    {
      code: 'export const LINK_MODE = { 0: "imported_file", 1: "imported_url" } as const;',
      filename: DOMAIN,
      errors: [{ messageId: "exported" }],
    },
    {
      code: 'const LINK_MODE = { 0: "imported_file" } as const;\nexport { LINK_MODE };',
      filename: DOMAIN,
      errors: [{ messageId: "exported" }],
    },
    {
      code: 'const LINK_MODE = { 0: "imported_file" } as const;\nexport default LINK_MODE;',
      filename: DOMAIN,
      errors: [{ messageId: "exported" }],
    },
    {
      code: 'const MODES: Record<number, string> = { 0: "imported_file", 1: "imported_url" };',
      filename: QUERY,
      errors: [{ messageId: "outside" }],
    },
  ],
});

tester.run("no-domain-cast", noDomainCast, {
  valid: [
    {
      code: "const mode = Number(found[0]) as LinkMode;",
      filename: DOMAIN,
      options: [{ types: ["LinkMode"] }],
    },
    {
      code: "const rows = JSON.parse(text) as Creator[];",
      filename: QUERY,
      options: [{ types: ["LinkMode"] }],
    },
    {
      code: "const rows = sql<{ mode: LinkMode }>`select linkMode as mode from itemAttachments`;",
      filename: QUERY,
      options: [{ types: ["LinkMode"] }],
    },
  ],
  invalid: [
    {
      code: "const mode = row.linkMode as LinkMode;",
      filename: QUERY,
      options: [{ types: ["LinkMode"] }],
      errors: [{ messageId: "cast" }],
    },
    {
      code: "const mode = row.linkMode as unknown as LinkMode | null;",
      filename: QUERY,
      options: [{ types: ["LinkMode"] }],
      errors: [{ messageId: "cast" }],
    },
  ],
});

tester.run("item-query-statement", itemQueryStatement, {
  valid: [
    'import type { ItemQueryDatabase } from "./database.ts";',
    'import { type ItemQueryDatabase, readRows } from "./database.ts";',
    'const rows = yield* readRows("item-notes", itemNotes({ itemIDs }));',
    "const path = paths.get(collectionID);",
  ],
  invalid: [
    {
      code: 'import { ItemQueryDatabase } from "./database.ts";',
      errors: [{ messageId: "direct" }],
    },
    {
      code: "const row = client.get(sql`select max(itemID) as high from items`);",
      errors: [{ messageId: "direct" }],
    },
    {
      code: "const rows = db.all(itemNotes({ itemIDs }));",
      errors: [{ messageId: "direct" }],
    },
  ],
});

tester.run("keyed-reads", keyedReads, {
  valid: [
    "const rows = db.all(notes({ keys: jsonList(keys) }));",
    "return keys.map((key) => byKey.get(key));",
    'for (const row of yield* readRows("tag-names", tagNames({ itemIDs }))) names.push(row.name);',
    'while (full) { const page = yield* readRows("tag-names", tagPage({ afterTagID })); }',
    'for (let start = 0; start < ids.length; start += SIZE) yield* readItemIDs("children", children({ itemIDs: jsonList(ids.slice(start, start + SIZE)) }));',
  ],
  invalid: [
    {
      code: "for (const itemID of itemIDs) rows.push(...db.all(note({ itemID })));",
      errors: [{ messageId: "keyed" }],
    },
    {
      code: "return itemIDs.flatMap((itemID) => db.all(note({ itemID })));",
      errors: [{ messageId: "keyed" }],
    },
    {
      code: 'for (const { tagID, name } of kept) if ((yield* readRows("tag-use", tagUse({ tagID, libraryIDs }))).length > 0) used.push(name);',
      errors: [{ messageId: "keyed" }],
    },
    {
      code: "for (let at = 0; at < ids.length; at++) db.get(note({ itemID: ids[at] }));",
      errors: [{ messageId: "keyed" }],
    },
    {
      code: "for (let at = 0; at < ids.length; at += 1) db.get(note({ itemID: ids[at] }));",
      errors: [{ messageId: "keyed" }],
    },
  ],
});

tester.run("account-user-id", accountUserID, {
  valid: [
    "const { userID, username } = getZoteroIdentity(client);",
    "const identity = getZoteroIdentity(db);",
    "const accountUserID = getAccountUserID(client);",
  ],
  invalid: [
    {
      code: "const accountUserID = getZoteroIdentity(client).userID;",
      errors: [{ messageId: "userID" }],
    },
    {
      code: "const { userID } = getZoteroIdentity(client);",
      errors: [{ messageId: "userID" }],
    },
  ],
});

const SEARCH = "/repo/packages/db/src/search/inside-rows.ts";

tester.run("match-row-id", matchRowId, {
  valid: [
    {
      code: "sql`select 1 from itemEnds where itemEnds match ${words} and rowid = cast(${id} as integer)`;",
      filename: SEARCH,
    },
    {
      code: "sql`select 1 from itemEnds as i join u on u.id = i.rowid where itemEnds match ${words} and i.rowid < ${below}`;",
      filename: SEARCH,
    },
    { code: "sql`select 1 from items where rowid = ${id}`;", filename: SEARCH },
  ],
  invalid: [
    {
      code: "sql`select 1 from itemEnds where itemEnds match ${words} and rowid = ${id}`;",
      filename: SEARCH,
      errors: [{ messageId: "real" }],
    },
    {
      code: "db.all(`select 1 from itemEnds where itemEnds match :words and rowid = :id`);",
      filename: SEARCH,
      errors: [{ messageId: "real" }],
    },
  ],
});
