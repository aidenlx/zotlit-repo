import type { ReferenceActionDeps } from "#obsidian/references/actions.ts";
import { createReferenceActions } from "#obsidian/references/actions.ts";
import { Option } from "effect";
import type { App } from "obsidian";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

export function referenceActions(deps: Partial<ReferenceActionDeps> = {}) {
  return createReferenceActions({
    app: stubService<App>("App", {}),
    getSourcePath: () => "notes/tidal.md",
    openIndexedKey: () => undefined,
    showInLibrary: () => undefined,
    openLinkText: () => undefined,
    nextOccurrence: () => 0,
    revealOccurrence: () => undefined,
    onChangeStyle: Option.none(),
    getCopySnapshot: () => null,
    writeClipboard: () => Promise.resolve("rich"),
    reportCopy: () => undefined,
    ...deps,
  });
}
