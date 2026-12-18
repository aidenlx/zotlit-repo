import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizePath, parseSync } from "vite";
import { expect, it } from "vitest";

import { getWorkspaceRoot } from "./package-roots.ts";
import { literalOf, nameOf, walkScopes } from "./scope-walk.ts";

it("routes upstream retry delays through the shared decoder", async () => {
  const root = await getWorkspaceRoot(import.meta.dirname);
  const readers: string[] = [];
  for (const file of globSync("{apps,packages}/*/src/**/*.{ts,tsx}", {
    cwd: root,
    exclude: [
      "**/__fixtures__/**",
      "**/__fixtures__.ts",
      "**/*.{test,browser-test}.ts*",
      "packages/{e2e,cloud-testing}/**",
    ],
  })) {
    const source = readFileSync(join(root, file), "utf8");
    if (!/retry|backoff/i.test(source)) continue;
    const record = (field: string) =>
      readers.push(`${normalizePath(file)} ${field}`);
    walkScopes(parseSync(file, source).program, ({ node, parent, path }) => {
      if (node.type === "Literal" || node.type === "TemplateLiteral") {
        if (parent?.type === "TSPropertySignature") return;
        const name = literalOf(node)?.toLowerCase();
        if (name === "retry-after" || name === "backoff") record(name);
      }
      if (node.type === "MemberExpression") {
        const name = nameOf(node);
        if (!node.computed && name === "backoff") record(name);
        if (
          name === "retry" &&
          nameOf(node.object) !== "Effect" &&
          !/^packages\/(?:pdf-reader|library-view)\//.test(normalizePath(file))
        )
          record(".retry");
      }
      if (node.type === "Property" && node.key.type === "Identifier") {
        if (node.key.name === "backoff") record("backoff");
        if (node.key.name === "retry") {
          if (parent?.type === "ObjectPattern") record(".retry");
          const call = path.at(-3);
          if (
            call?.type === "CallExpression" &&
            nameOf(call.callee) === "Struct"
          )
            record("retry");
        }
      }
      if (node.type === "CallExpression") {
        const name = nameOf(node.callee);
        if (
          name === "retryAfterSeconds" ||
          name === "backoffSeconds" ||
          name === "retryDelayMs"
        )
          record(name);
      }
    });
  }

  expect(readers.sort()).toEqual([
    "packages/account/src/core/refusal.ts retry-after",
    "packages/account/src/core/refusal.ts retryDelayMs",
    "packages/plugin-services/src/core/attachment-file/zotero-storage.ts backoffSeconds",
    "packages/plugin-services/src/core/attachment-file/zotero-storage.ts retryAfterSeconds",
    "packages/plugin-services/src/core/zotero-local-api/wire.ts retryAfterSeconds",
    "packages/plugin-services/src/obsidian/library-source/library-stream.ts .retry",
    "packages/shared/src/retry-delay.ts backoff",
    "packages/shared/src/retry-delay.ts retry-after",
    "packages/shared/src/retry-delay.ts retryDelayMs",
    "packages/web-library/src/api-client.ts backoffSeconds",
    "packages/web-library/src/api-client.ts retryAfterSeconds",
    "packages/zotero-api/src/local-write.ts retry-after",
    "packages/zotero-api/src/stream.ts retry",
    "packages/zotero-api/src/stream.ts retryDelayMs",
    "packages/zotero-api/src/web-api.ts backoff",
    "packages/zotero-api/src/web-api.ts retry-after",
  ]);
});
