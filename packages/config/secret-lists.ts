import { readFileSync } from "node:fs";
import { join } from "node:path";

import { envNames } from "./env-schema.ts";

/**
 * The modules that hand a secret to the party that consumes it: a request
 * header, the PDF engine, a secret-storage record or a token codec.
 */
export const secretAdapters = [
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

/** The files that send a secret: the adapters, and the files that forward one. */
export const secretSinkFiles = [
  ...secretAdapters,
  // Forwards the Authorization header of Zotero, and unwraps no Redacted.
  "apps/zotero/src/storage/direct-upload.ts",
];

/** Tests and fixtures build made-up secrets and read them back. */
export const secretTestFiles = [
  "**/*.test.{ts,tsx}",
  "**/*.browser-test.ts",
  "**/*.bench.ts",
  "**/__fixtures__/**",
  "**/__fixtures__.ts",
  "**/__mocks__/**",
];
