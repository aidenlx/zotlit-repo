import type { App, Workspace } from "obsidian";
import { describe, expect, it, vi } from "vitest";

import { noticeContentOf } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
// @vitest-environment happy-dom
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { objectContaining } from "@zotlit/shared/__fixtures__/matchers";

import { missingPartialNotice } from "./workbench-recovery.ts";

import { MissingPartialError } from "#core/template/errors.ts";

function makeApp(): { app: App; trigger: ReturnType<typeof vi.fn> } {
  const trigger = vi.fn();
  return {
    app: stubService<App>("App", {
      workspace: stubService<Workspace>("Workspace", { trigger }),
    }),
    trigger,
  };
}

describe("missingPartialNotice", () => {
  it("routes the action to the document whose call named the missing partial", () => {
    const { app, trigger } = makeApp();
    const error = new MissingPartialError(
      "templates/zotlit-profile.reading.md",
      "venue-line",
      new Error("Template not found"),
    );

    const [action] =
      noticeContentOf(missingPartialNotice(error, { app })).actions ?? [];
    action?.run();

    expect(trigger).toHaveBeenCalledExactlyOnceWith(
      "zotlit:open-template-workbench",
      {
        document: "templates/zotlit-profile.reading.md",
        problem: objectContaining({
          diagnostic: objectContaining({
            code: "missing-partial",
            params: { name: "venue-line" },
          }),
        }),
      },
    );
  });
});
