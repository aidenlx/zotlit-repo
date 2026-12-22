import { Effect } from "effect";
import type { Command } from "obsidian";
import { afterAll, describe, expect, it, vi } from "vitest";

import { createMockPlugin } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { openTestBridge } from "@zotlit/plugin-kernel/__fixtures__/effect-bridge.ts";

import type { HistorySurface } from "./actions.ts";
import { addAnnotationHistoryActions } from "./actions.ts";
import type { HistoryDirection } from "./history.ts";

const bridge = openTestBridge();
afterAll(() => bridge[Symbol.asyncDispose]());

interface Surface extends HistorySurface {
  readonly stepped: readonly HistoryDirection[];
}

function surface(historyAttachment: string | null): Surface {
  const stepped: HistoryDirection[] = [];
  return {
    historyAttachment,
    stepped,
    stepHistory: (direction) => stepped.push(direction),
  };
}

function setup({
  active = surface("RGRPDF24"),
  undo = true,
  redo = true,
}: {
  active?: HistorySurface | null;
  undo?: boolean;
  redo?: boolean;
} = {}) {
  const plugin = createMockPlugin();
  const canUndo = vi.fn(() => Effect.succeed(undo));
  const canRedo = vi.fn(() => Effect.succeed(redo));
  addAnnotationHistoryActions(plugin, {
    annotations: { canUndo, canRedo },
    bridge,
    activeSurface: () => active,
  });
  const command = (id: string): Command => {
    const registered = plugin.commands.get(id);
    if (!registered) throw new Error(`${id} was not registered`);
    return registered;
  };
  return { canRedo, canUndo, command };
}

describe("the Annotation History commands", () => {
  it("steps the active surface, in the direction the command names", () => {
    const active = surface("RGRPDF24");
    const { command } = setup({ active });

    expect(command("undo-annotation-change").checkCallback?.(false)).toBe(true);
    expect(command("redo-annotation-change").checkCallback?.(false)).toBe(true);

    expect(active.stepped).toEqual(["undo", "redo"]);
  });

  it("asks about the Attachment the active surface shows", () => {
    const { canRedo, canUndo, command } = setup({
      active: surface("ABCD2345g42"),
    });

    command("undo-annotation-change").checkCallback?.(true);
    command("redo-annotation-change").checkCallback?.(true);

    expect(canUndo).toHaveBeenCalledExactlyOnceWith("ABCD2345g42");
    expect(canRedo).toHaveBeenCalledExactlyOnceWith("ABCD2345g42");
  });

  it("leaves the palette where the history holds nothing that way", () => {
    const active = surface("RGRPDF24");
    const { command } = setup({ active, undo: false });

    expect(command("undo-annotation-change").checkCallback?.(true)).toBe(false);
    expect(command("redo-annotation-change").checkCallback?.(true)).toBe(true);
    expect(active.stepped).toEqual([]);
  });
});
