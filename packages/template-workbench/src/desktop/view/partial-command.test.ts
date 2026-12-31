import { it } from "@effect/vitest";
import { Effect, Exit, Fiber, Layer } from "effect";
import type { App } from "obsidian";
import { expect } from "vitest";

import { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import {
  Template,
  templateFailure,
} from "@zotlit/notes/obsidian/template/service.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { createSharedPartialEffect } from "./partial-command.ts";

import { openedPartialPrompt } from "#__fixtures__/partial-prompt.ts";

it.effect.each(["interrupt", "failure"] as const)(
  "reports a Shared Partial write stopped by %s",
  (reason) =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      using logs = captureLogRecords("error");
      const app = stubService<App>("App", {});
      const flow = createSharedPartialEffect(app, {
        name: "authors",
        open: false,
      }).pipe(
        Effect.provide([
          Layer.mock(Template, {
            getPartialNames: Effect.succeed([]),
            createPartial: () =>
              reason === "interrupt"
                ? Effect.interrupt
                : Effect.fail(templateFailure(new Error("disk full"))),
          }),
          Layer.mock(Workspace, {}),
          Layer.mock(Vault, {}),
          Layer.mock(Profile, {}),
          Layer.succeed(Notifier, notifier.service),
        ]),
      );
      using prompt = openedPartialPrompt();
      const fiber = yield* Effect.forkChild(flow);
      const modal = yield* Effect.promise(() => prompt.opened);
      modal.submit();
      const exit = yield* Fiber.await(fiber);
      expect(Exit.hasInterrupts(exit)).toBe(reason === "interrupt");
      expect(Exit.isSuccess(exit) ? exit.value : "released").toBe(
        reason === "interrupt" ? "released" : null,
      );
      expect(logs.records).toHaveLength(reason === "failure" ? 1 : 0);
      expect(notifier.notices).toHaveLength(reason === "failure" ? 1 : 0);
    }),
);
