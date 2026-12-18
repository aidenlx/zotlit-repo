import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizePath, parseSync, Visitor } from "vite";
import { expect, it } from "vitest";

import { getWorkspaceRoot } from "./package-roots.ts";
import { literalOf, nameOf } from "./scope-walk.ts";

it("routes upstream retry delays through the shared decoder", async () => {
  const root = await getWorkspaceRoot(import.meta.dirname);
  const readers: string[] = [];
  for (const file of globSync("{apps,packages}/*/src/**/*.{ts,tsx}", {
    cwd: root,
    exclude: [
      "**/__fixtures__/**",
      "**/__fixtures__.ts",
      "**/*test.ts*",
      "packages/{e2e,cloud-testing}/**",
    ],
  })) {
    const source = readFileSync(join(root, file), "utf8");
    if (!/retry|backoff/i.test(source)) continue;
    const record = (field: string) =>
      readers.push(`${normalizePath(file)} ${field}`);
    const header = (value: string | undefined) => {
      const name = value?.toLowerCase();
      if (name === "retry-after" || name === "backoff") record(name);
    };
    new Visitor({
      Literal(node) {
        header(literalOf(node));
      },
      TemplateLiteral(node) {
        header(literalOf(node));
      },
      MemberExpression(node) {
        if (!node.computed && nameOf(node) === "backoff") record("backoff");
        if (nameOf(node) === "retry" && nameOf(node.object) === "event")
          record("event.retry");
      },
      Property(node) {
        if (node.key.type !== "Identifier") return;
        if (node.key.name === "backoff") record("backoff");
        if (
          node.key.name === "retry" &&
          node.value.type === "CallExpression" &&
          nameOf(node.value.callee) === "pipe"
        )
          record("retry");
      },
      CallExpression(node) {
        const name = nameOf(node.callee);
        if (name === "retryAfterSeconds" || name === "backoffSeconds")
          record(name);
      },
    }).visit(parseSync(file, source).program);
  }

  expect(readers.sort()).toEqual([
    "packages/account/src/core/refusal.ts retryAfterSeconds",
    "packages/plugin-services/src/core/attachment-file/zotero-storage.ts backoffSeconds",
    "packages/plugin-services/src/core/attachment-file/zotero-storage.ts retryAfterSeconds",
    "packages/plugin-services/src/core/zotero-local-api/wire.ts retry-after",
    "packages/plugin-services/src/core/zotero-local-api/wire.ts retryAfterSeconds",
    "packages/plugin-services/src/obsidian/library-source/library-stream.ts event.retry",
    "packages/shared/src/retry-delay.ts backoff",
    "packages/shared/src/retry-delay.ts retry-after",
    "packages/web-library/src/api-client.ts backoffSeconds",
    "packages/web-library/src/api-client.ts retryAfterSeconds",
    "packages/zotero-api/src/local-write.ts retry-after",
    "packages/zotero-api/src/stream.ts retry",
    "packages/zotero-api/src/web-api.ts backoff",
    "packages/zotero-api/src/web-api.ts retry-after",
  ]);
});
