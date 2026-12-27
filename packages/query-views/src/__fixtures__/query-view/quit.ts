import type { App, Plugin } from "obsidian";

import { hostAppParts } from "@zotlit/notes/__fixtures__/host-app.ts";
import { createObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import { askToQuit } from "@zotlit/obsidian-kit/__fixtures__/quit.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { QueryFiles } from "#obsidian/query-view/query-files.ts";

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
