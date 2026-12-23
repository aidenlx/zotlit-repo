import { readFileSync } from "node:fs";
import { join } from "node:path";

import { envNames } from "./env-schema.ts";

/**
 * The modules that hand a secret to the party that consumes it: a request
 * header, the PDF engine, a secret-storage record or a token codec.
 */
export const secretAdapters = [
  "packages/query-views/src/desktop/mcp/credentials.ts",
  "packages/web-library/src/api-client.ts",
  "packages/plugin-kernel/src/zotero-http.ts",
  "packages/obsidian-kit/src/obsidian-secret-storage.ts",
  "packages/plugin-services/src/obsidian/zotero-local-api/client.ts",
  "packages/plugin-services/src/core/attachment-file/zotero-storage.ts",
  "packages/plugin-services/src/core/attachment-file/webdav.ts",
  "packages/plugin-services/src/obsidian/zotero-local-api/write-authorization.ts",
  "packages/account/src/obsidian/storage.ts",
  "packages/account/src/core/session-record.ts",
  "packages/account/src/core/oauth.ts",
  "packages/account/src/core/api.ts",
  "packages/pdf-reader/src/core/engine/engine.ts",
  "packages/pdf-reader/src/obsidian/legacy-text.ts",
  "apps/zotero/src/cloud/zotero-port.ts",
  "apps/zotero/src/cloud/cloud-api.ts",
  "apps/zotero/src/cloud/password-field.ts",
];

export const envLists = envNames(
  readFileSync(join(import.meta.dirname, "../../.env.schema"), "utf8"),
);

export const secretSinks = {
  /** The header names that carry a secret. */
  names: [
    "authorization",
    "proxy-authorization",
    "zotero-api-key",
    "x-api-key",
    "cookie",
  ],
  /** The calls that store a secret or put it into a header. */
  calls: ["setSecret", "bearerToken", "basicAuth"],
};

export const secretSinkFiles = [
  ...secretAdapters,
  // Forwards the Authorization header of Zotero, and unwraps no Redacted.
  "apps/zotero/src/storage/direct-upload.ts",
];

/** Makes each LogText, and unwraps the cause of a failure to keep its facts. */
export const researchTextAdapters = ["packages/shared/src/log-text.ts"];

const PLUGIN_UI = "logs of the plugin UI, which stay on the user's device";

/** A log takes no research text in any source file but these, so a new package or folder is checked. Each has its reason. */
export const researchTextExceptions = {
  "packages/shared/src/log-text.ts": "makes each LogText",
  "packages/shared/src/machine/machine.ts":
    "logs the names that the code of a machine gives its states and events",
  "packages/plugin-kernel/src/*.ts": PLUGIN_UI,
  "packages/plugin-kernel/src/worker/effect-log-port.ts":
    "forwards the records of a worker, whose code is checked",
  "packages/query-views/src/{obsidian,desktop}/**": PLUGIN_UI,
  "packages/{annotations,citations,library-view,notes,template-workbench}/src/**":
    PLUGIN_UI,
  "packages/{account,obsidian-desktop,obsidian-kit,plugin-services,plugin-shell}/src/**":
    PLUGIN_UI,
  "packages/{pdf-reader,reader-feature}/src/**": PLUGIN_UI,
  "apps/obsidian/src/**": PLUGIN_UI,
} as const;

export const secretTestFiles = [
  "**/*.test.{ts,tsx}",
  "**/*.browser-test.ts",
  "**/*.bench.ts",
  "**/__fixtures__/**",
  "**/__fixtures__.ts",
  "**/__mocks__/**",
];
