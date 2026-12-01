import type { E2eServices } from "@zotlit/obsidian/e2e";
import type { ReaderApi } from "@zotlit/reader-api";
import type { E2eServices as ReaderServices } from "@zotlit/reader/e2e";

import type { createPageHelpers } from "./page-helpers.ts";
import type { PageApp } from "./page-host.ts";

export interface PageRequire {
  (id: "@electron/remote"): typeof import("@electron/remote");
  (id: "electron"): typeof import("electron");
  (id: "crypto"): typeof import("node:crypto");
  (id: "fs"): typeof import("node:fs");
  (id: "node:fs"): typeof import("node:fs");
  (id: "path"): typeof import("node:path");
  (id: "node:path"): typeof import("node:path");
  (id: "node:child_process"): typeof import("node:child_process");
  (id: "node:sqlite"): typeof import("node:sqlite");
  (id: "url"): typeof import("node:url");
  (id: "v8"): typeof import("node:v8");
  (id: "vm"): typeof import("node:vm");
}

export interface ObsidianContext {
  app: PageApp;
  require: PageRequire;
  zotlit: { services: E2eServices };
  reader: { services: ReaderServices; api: ReaderApi | undefined };
  page: ReturnType<typeof createPageHelpers>;
}

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type JsonCompatible<T> = T extends JsonValue | undefined | void
  ? T
  : T extends (...args: never[]) => unknown
    ? never
    : T extends readonly unknown[]
      ? { [K in keyof T]: JsonCompatible<T[K]> }
      : T extends object
        ? { [K in keyof T]: JsonCompatible<T[K]> }
        : never;
