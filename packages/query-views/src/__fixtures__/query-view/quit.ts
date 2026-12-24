import type { App, Plugin, Tasks } from "obsidian";

import { hostAppParts } from "@zotlit/notes/__fixtures__/host-app.ts";
import { createObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { QueryFiles } from "#obsidian/query-view/query-files.ts";

/** Asks as Obsidian does before it quits, and returns the promises that it then waits for. */
export function askToQuit(ask: (tasks: Tasks) => void): Promise<unknown>[] {
  const waits: Promise<unknown>[] = [];
  ask({
    add: (start) => void waits.push(start()),
    addPromise: (promise) => void waits.push(promise),
    isEmpty: () => waits.length === 0,
    promise: () => Promise.all(waits),
  });
  return waits;
}

export function queryFilesAtQuit(): {
  files: QueryFiles;
  quit: () => Promise<unknown>[];
} {
  const host = createObsidianHost({});
  const files = new QueryFiles(
    stubService<Plugin>("Plugin", {
      app: stubService<App>("App", {
        workspace: hostAppParts(host).workspace,
      }),
      registerEvent: () => {},
    }),
  );
  return {
    files,
    quit: () => askToQuit((tasks) => host.workspace.trigger("quit", tasks)),
  };
}
