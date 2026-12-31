import type { TestProject } from "vitest/node";

import { refuseFullRun, unfocusedVitestRun } from "@zotlit/config/focused-run";
import {
  acquireDesktopSlotOrExit,
  SILENCE_LIMIT_MS,
} from "@zotlit/scripts/desktop-slot";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { assertDevBundleFresh } from "#bundle-freshness.ts";
import { pinPdfSidebar } from "#pdf-sidebar-pin.ts";
import { isObsidianReachable } from "#vault-script.ts";

export default async function setup({ vitest }: TestProject) {
  const unfocused = unfocusedVitestRun(vitest, {
    command: "pnpm --filter @zotlit/e2e docs-walk",
    instead:
      "pnpm --filter @zotlit/e2e docs-walk src/docs-walks/<slug>.walk.e2e.ts",
  });
  if (unfocused) refuseFullRun(unfocused);
  const cwd = await getWorkspaceRoot(import.meta.dirname);
  const slot = await acquireDesktopSlotOrExit({
    cwd,
    command: "pnpm docs-walk",
    silenceMs: SILENCE_LIMIT_MS.docsWalk,
  });
  const pdfSidebar = await (async () => {
    if (!(await isObsidianReachable(cwd))) return;
    await assertDevBundleFresh(cwd, "apps/reader");
    await assertDevBundleFresh(cwd, "apps/obsidian");
    return await pinPdfSidebar();
  })().catch((error: unknown) => {
    slot.release();
    throw error;
  });
  if (!pdfSidebar) {
    slot.release();
    return;
  }
  return async () => {
    try {
      await pdfSidebar[Symbol.asyncDispose]();
    } finally {
      slot.release();
    }
  };
}
