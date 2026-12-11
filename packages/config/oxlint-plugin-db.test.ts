import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { inlinePrepared } from "./oxlint-plugin-db.ts";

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
