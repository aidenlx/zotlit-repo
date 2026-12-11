import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import {
  accountUserID,
  inlinePrepared,
  itemQueryStatement,
  keyedReads,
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

tester.run("inline-prepared", inlinePrepared, {
  valid: [
    "const row = attachmentByKeyQuery.prepared(db).all({ libraryID, key })[0];",
    "return lastItemIDQuery.prepared(db).all()[0]!.itemID;",
    "rows = (query.prepared(client) as Statement).all(params);",
    "fn.prepared = prepared;",
  ],
  invalid: [
    {
      code: "const stmt = itemsQuery.prepared(db);\nconst rows = stmt.all({ libraryID });",
      errors: [{ messageId: "hoisted" }],
    },
    {
      code: "export const prepared = tagsQuery.prepared(db);",
      errors: [{ messageId: "hoisted" }],
    },
    {
      code: "run(itemsQuery.prepared(db));",
      errors: [{ messageId: "hoisted" }],
    },
  ],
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
      code: "const id = sql<number>`i.itemID`;",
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
    {
      code: "const mode = sql<LinkMode>`${itemAttachments.linkMode}`;",
      filename: QUERY,
      options: [{ types: ["LinkMode"] }],
      errors: [{ messageId: "cast" }],
    },
  ],
});

tester.run("item-query-statement", itemQueryStatement, {
  valid: [
    'import type { ItemQueryDatabase } from "./database.ts";',
    'import { type ItemQueryDatabase, defineStatement } from "./database.ts";',
    "const rows = yield* tagsStatement.all({ libraryID });",
    "const path = paths.get(collectionID);",
    "for (const value of paths.values()) use(value);",
  ],
  invalid: [
    {
      code: 'import { ItemQueryDatabase } from "./database.ts";',
      errors: [{ messageId: "direct" }],
    },
    {
      code: "return db.select().from(items).where(eq(items.libraryID, libraryID)).all();",
      errors: [{ messageId: "direct" }],
    },
    {
      code: "const row = client.get(sql`select max(itemID) as high from items`);",
      errors: [{ messageId: "direct" }],
    },
    {
      code: "const rows = itemsQuery.prepared(client).all({ libraryID });",
      errors: [{ messageId: "direct" }],
    },
  ],
});

tester.run("keyed-reads", keyedReads, {
  valid: [
    'db.select().from(libraries).where(inArray(libraries.type, ["user", "group"])).all();',
    "db.select().from(itemAttachments).where(inArray(itemAttachments.linkMode, [0, 1] as const)).all();",
    "const row = noteQuery.prepared(db).all({ itemID })[0];",
  ],
  invalid: [
    {
      code: "db.select().from(items).where(inArray(items.itemID, itemIDs)).all();",
      errors: [{ messageId: "keyed" }],
    },
    {
      code: "db.select().from(items).where(inArray(items.itemID, [...itemIDs])).all();",
      errors: [{ messageId: "keyed" }],
    },
    {
      code: "for (const itemID of itemIDs) rows.push(...noteQuery.prepared(db).all({ itemID }));",
      errors: [{ messageId: "keyed" }],
    },
    {
      code: "return itemIDs.flatMap((itemID) => noteQuery.prepared(db).all({ itemID }));",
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
