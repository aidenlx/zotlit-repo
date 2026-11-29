// @vitest-environment happy-dom
import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Layer, Logger } from "effect";
import type { App } from "obsidian";
import { beforeEach, expect, vi } from "vitest";

import { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import {
  Template,
  templateFailure,
} from "@zotlit/notes/obsidian/template/service.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import {
  ButtonComponent,
  Modal,
  controlsOf,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { createSharedPartialEffect } from "./partial-command.ts";

beforeEach(() => {
  Modal.instances.length = 0;
});

it.effect.each(["interrupt", "failure"] as const)(
  "reports a Shared Partial write stopped by %s",
  (reason) =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      const errors: unknown[] = [];
      const app = stubService<App>("App", {});
      const flow = createSharedPartialEffect(app, {
        name: "authors",
        open: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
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
            Logger.layer([
              Logger.make(({ logLevel, message }) => {
                if (logLevel === "Error") errors.push(message);
              }),
            ]),
          ),
        ),
      );
      const opened = yield* Deferred.make<Modal>();
      const open = Reflect.get<Modal, "open">(Modal.prototype, "open");
      using _open = vi
        .spyOn(Modal.prototype, "open")
        .mockImplementation(function (this: Modal) {
          open.call(this);
          Deferred.doneUnsafe(opened, Exit.succeed(this));
        });
      const fiber = yield* Effect.forkChild(flow);
      const modal = yield* Deferred.await(opened);
      expect(Modal.instances).toEqual([modal]);
      modal.onOpen();
      const create = controlsOf(
        modal.modalEl.querySelector<HTMLElement>(".modal-button-container")!,
      ).find(
        (control): control is ButtonComponent =>
          control instanceof ButtonComponent &&
          control.text === m.partial_new_action(),
      );
      expect(create).toBeInstanceOf(ButtonComponent);
      create!.click();
      const exit = yield* Fiber.await(fiber);
      expect(Exit.hasInterrupts(exit)).toBe(reason === "interrupt");
      expect(Exit.isSuccess(exit) ? exit.value : "released").toBe(
        reason === "interrupt" ? "released" : null,
      );
      expect(errors).toHaveLength(reason === "failure" ? 1 : 0);
      expect(notifier.notices.map((notice) => notice.messages)).toEqual(
        reason === "failure" ? [[m.notice_partial_create_failed()]] : [],
      );
    }),
);
