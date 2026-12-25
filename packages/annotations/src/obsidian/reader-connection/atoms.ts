import { Stream } from "effect";

import type { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { held } from "@zotlit/obsidian-kit/view-atoms.ts";

import type { ReaderConnection } from "./service.ts";
import { readerStatusChanges } from "./status.ts";

export const readerStatusAtom = held(
  Stream.unwrap(readerStatusChanges),
  "connected",
);

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    ReaderConnection: ReaderConnection;
    ObsidianApp: ObsidianApp;
  }
}
