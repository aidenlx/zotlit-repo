import { getLogger } from "@logtape/logtape";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";

import { attachPane } from "./pane.ts";

const logger = getLogger(["zotlit", "zotero", "cloud"]);

// addon/prefs.xhtml sends this topic with the root of the ZotLit pane when
// Zotero loads the pane.
const PANE_TOPIC = "zotlit-prefs-pane-load";

function isElement(subject: unknown): subject is Element {
  return (
    typeof subject === "object" &&
    subject !== null &&
    "ownerDocument" in subject &&
    "addEventListener" in subject
  );
}

export function registerCloud(
  line: WorkerLine,
  clientVersion: string,
): Disposable {
  using stack = new DisposableStack();
  const panes = new Set<Disposable>();
  stack.defer(() => {
    for (const pane of panes) pane[Symbol.dispose]();
    panes.clear();
  });
  const observer = {
    observe(subject: unknown) {
      if (!isElement(subject)) return;
      const pane = attachPane(subject, {
        line,
        clientVersion,
        onClose: () => panes.delete(pane),
      });
      panes.add(pane);
    },
  };
  Services.obs.addObserver(observer, PANE_TOPIC);
  stack.defer(() => Services.obs.removeObserver(observer, PANE_TOPIC));
  logger.info("ZotLit Cloud file sync registered", { line });
  return stack.move();
}
