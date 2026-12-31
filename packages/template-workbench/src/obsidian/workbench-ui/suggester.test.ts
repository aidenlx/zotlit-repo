import type { Fiber } from "effect";
import { Cause, Effect, Exit } from "effect";
import type { App } from "obsidian";
import { describe, expect, it, vi } from "vitest";

import { SuggestModal } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { WorkbenchSuggesterRequest } from "./suggester.ts";
import { chooserWindow, chooseWorkbenchOption } from "./suggester.ts";

function settled<A, E>(fiber: Fiber.Fiber<A, E>): Promise<A> {
  return new Promise((resolve, reject) =>
    fiber.addObserver((exit) => {
      if (Exit.isSuccess(exit)) return resolve(exit.value);
      const failure = Cause.squash(exit.cause);
      return reject(
        failure instanceof Error
          ? failure
          : new Error(String(failure), { cause: failure }),
      );
    }),
  );
}

const app = stubService<App>("App", {});
const run = Effect.runFork;
const choose = (request: WorkbenchSuggesterRequest) =>
  run(chooseWorkbenchOption(app, request));

describe("Workbench chooser", () => {
  it("keeps the latest item search when an earlier query finishes last", async () => {
    using open = vi.spyOn(SuggestModal.prototype, "open");
    const first = Promise.withResolvers<{ id: string; label: string }[]>();
    const second = Promise.withResolvers<{ id: string; label: string }[]>();
    choose({
      title: "Items",
      groups: [],
      search: {
        run,
        items: vi
          .fn()
          .mockReturnValueOnce(Effect.promise(() => first.promise))
          .mockReturnValueOnce(Effect.promise(() => second.promise)),
      },
    });
    const modal = open.mock.contexts.at(-1)! as SuggestModal<unknown>;
    const older = modal.getSuggestions("roug");
    const newer = modal.getSuggestions("ioannidis");
    second.resolve([]);
    await newer;
    first.resolve([{ id: "stale", label: "Rougier" }]);
    await expect(older).resolves.toEqual([]);
    modal.close();
  });

  it("chooses the first item of the typed query's answer when Enter comes before it", async () => {
    using open = vi.spyOn(SuggestModal.prototype, "open");
    const figures = { id: "DMRGRART", label: "Ten simple rules" };
    const rules = { id: "RUGIER24", label: "Ten simple rules" };
    const typed = Promise.withResolvers<(typeof rules)[]>();
    const chosen = choose({
      title: "Items",
      groups: [],
      search: {
        run,
        items: vi
          .fn()
          .mockReturnValueOnce(Effect.succeed([figures, rules]))
          .mockReturnValueOnce(Effect.promise(() => typed.promise)),
      },
    });
    const modal = open.mock.contexts.at(-1)! as SuggestModal<unknown>;
    const [earlier] = await modal.getSuggestions("ten");
    void modal.getSuggestions("ten simple rules");

    modal.selectSuggestion(earlier, { type: "click" } as MouseEvent);
    modal.selectSuggestion(earlier, { type: "keydown" } as KeyboardEvent);
    typed.resolve([rules, figures]);

    await expect(settled(chosen)).resolves.toBe("RUGIER24");
  });

  it("waits on Enter before the first item answer, while the list has no row", async () => {
    using open = vi.spyOn(SuggestModal.prototype, "open");
    const rules = { id: "RUGIER24", label: "Ten simple rules" };
    const typed = Promise.withResolvers<(typeof rules)[]>();
    const chosen = choose({
      title: "Items",
      groups: [],
      search: {
        run,
        items: vi.fn().mockReturnValueOnce(Effect.promise(() => typed.promise)),
      },
    });
    const modal = open.mock.contexts.at(-1)! as SuggestModal<unknown>;
    void modal.getSuggestions("ten simple rules");

    modal.selectActiveSuggestion({ type: "keydown" } as KeyboardEvent);
    typed.resolve([rules]);

    await expect(settled(chosen)).resolves.toBe("RUGIER24");
  });

  it("answers with nothing when the reader cancels", async () => {
    using open = vi.spyOn(SuggestModal.prototype, "open");
    const chosen = choose({ title: "Styles", groups: [] });
    (open.mock.contexts.at(-1)! as SuggestModal<unknown>).close();
    await expect(settled(chosen)).resolves.toBeNull();
  });

  it("finds an option by words that land in different fields", () => {
    using open = vi.spyOn(SuggestModal.prototype, "open");
    const ieee = { id: "ieee", label: "IEEE", hint: "Engineering" };
    choose({
      title: "Styles",
      groups: [{ label: "Installed", options: [ieee] }],
    });
    const modal = open.mock.contexts.at(-1)! as SuggestModal<unknown>;
    expect(modal.getSuggestions("ee")).toHaveLength(1);
    expect(modal.getSuggestions("installed engineer")).toEqual([
      { ...ieee, group: "Installed" },
    ]);
    expect(modal.getSuggestions("apa")).toEqual([]);
  });

  it("opens in the window of the view that asked, or of the control that asked", () => {
    const window = (name: string) => ({ name }) as Window;
    const anchor = stubService<HTMLElement>("anchor", {
      ownerDocument: stubService<Document>("ownerDocument", {
        defaultView: window("control") as Window & typeof globalThis,
      }),
    });
    expect(chooserWindow({ anchor, window: window("view") }).name).toBe("view");
    expect(chooserWindow({ anchor }).name).toBe("control");
  });

  it("closes the chooser when its Effect is interrupted", () => {
    using open = vi.spyOn(SuggestModal.prototype, "open");
    using close = vi.spyOn(SuggestModal.prototype, "close");
    const fiber = choose({ title: "Styles", groups: [] });
    expect(open).toHaveBeenCalledOnce();

    fiber.interruptUnsafe();

    expect(close).toHaveBeenCalledOnce();
  });
});
