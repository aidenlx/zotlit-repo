// @vitest-environment happy-dom
import { it } from "@effect/vitest";
import { Deferred, Effect, Layer } from "effect";
import type { App } from "obsidian";
import { SuggestModal } from "obsidian";
import { expect, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { awaitModal } from "@zotlit/obsidian-kit/effect-modal.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";

import { chooseBatchProfile } from "./batch-profile-choice.ts";

import { interruptedWithin } from "#__fixtures__/note-feature/interrupt.ts";
import { unimplementedProfileDialogServices } from "#__fixtures__/profile/dialogs.ts";

function services() {
  return {
    layer: Layer.mergeAll(
      unimplementedProfileDialogServices,
      testNotifier().layer,
      Layer.mock(ZoteroPref, {
        current: Effect.succeed(
          stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", {
            dataDir: "",
          }),
        ),
      }),
    ),
  };
}

const app = stubService<App>("App", {
  keymap: stubService<App["keymap"]>("Keymap", {
    pushScope: vi.fn(),
    popScope: vi.fn(),
  }),
});

const answerPicker = Effect.fnUntraced(function* (
  modal: SuggestModal<unknown>,
  action: "new" | "import",
) {
  const rows = yield* Effect.promise(async () => modal.getSuggestions(""));
  const last = rows.at(-1)!;
  if (action === "new") {
    modal.onChooseSuggestion(last, new KeyboardEvent("keydown"));
    return;
  }
  const el = document.createElement("div");
  modal.renderSuggestion(last, el);
  el.querySelector("button")!.click();
});

it.effect.each(["new", "import"] as const)(
  "closes the %s Profile dialog the batch picker opened when the choice is interrupted",
  (action) =>
    Effect.gen(function* () {
      const pickerOpened = yield* Deferred.make<void>();
      const open = Reflect.get(SuggestModal.prototype, "open");
      using opened = vi
        .spyOn(SuggestModal.prototype, "open")
        .mockImplementation(function (this: SuggestModal<unknown>) {
          open.call(this);
          Deferred.doneUnsafe(pickerOpened, Effect.void);
        });
      const dialogOpened = yield* Deferred.make<void>();
      const close = vi.fn();
      const dialog = awaitModal<undefined>(() => {
        Deferred.doneUnsafe(dialogOpened, Effect.void);
        return { close };
      });
      const harness = services();
      const choice = yield* chooseBatchProfile(
        { app, createProfile: () => dialog, importProfile: () => dialog },
        {
          selection: { selector: "default", source: "bound", shouldAsk: true },
          previews: [],
        },
      ).pipe(
        Effect.provide(harness.layer),
        Effect.forkDetach({ startImmediately: true }),
      );
      yield* Deferred.await(pickerOpened);
      const picker = opened.mock.instances[0];
      expect(picker).toBeInstanceOf(SuggestModal);
      if (!(picker instanceof SuggestModal)) return;
      yield* answerPicker(picker, action);
      yield* Deferred.await(dialogOpened);
      const interruptedWithinResult = yield* interruptedWithin(choice);
      expect(interruptedWithinResult).toBe(true);
      expect(close).toHaveBeenCalledOnce();
    }),
);
