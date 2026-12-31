import { completionStatus, startCompletion } from "@codemirror/autocomplete";
import type { Extension } from "@codemirror/state";
import { StateEffect, StateField } from "@codemirror/state";
import { describe, expect, it, vi } from "vitest";

import { headlessEditor } from "./__fixtures__.ts";
import type { FieldPopup, FieldPopupKeys } from "./field-popup.ts";
import {
  fieldPopup,
  fieldPopupKeyHost,
  HostHold,
  listOnScreen,
  popupTakesKey,
} from "./field-popup.ts";
import { filterExpressionCompletion } from "./filter-expression-completion.ts";

function popup(members: Partial<FieldPopup> = {}): Extension {
  const shut = StateEffect.define<null>();
  const open = StateField.define<boolean>({
    create: () => true,
    update: (value, tr) => value && !tr.effects.some((e) => e.is(shut)),
  });
  const shown: FieldPopup = {
    close: (view) => {
      view.dispatch({ effects: shut.of(null) });
      return true;
    },
    ...members,
  };
  return [
    open,
    fieldPopup.of((view) => (view.state.field(open) ? shown : null)),
  ];
}

const key = (name: string, init: Partial<KeyboardEvent> = {}) =>
  ({ key: name, ...init }) as KeyboardEvent;

describe("the keys of a popup", () => {
  it.each(["Tab", "Enter"])("accepts on %s", (name) => {
    const accept = vi.fn(() => true);
    const { view } = headlessEditor({ extensions: popup({ accept }) });
    expect(popupTakesKey(key(name), view)).toBe(true);
    expect(accept).toHaveBeenCalledOnce();
  });

  it("closes one popup on each Escape, then lets the key pass", () => {
    const { view } = headlessEditor({ extensions: [popup(), popup()] });
    const taken = [1, 2, 3].map(() => popupTakesKey(key("Escape"), view));
    expect(taken).toEqual([true, true, false]);
  });

  it("leaves Tab to a popup that accepts nothing", () => {
    const { view } = headlessEditor({ extensions: popup() });
    expect(popupTakesKey(key("Tab"), view)).toBe(false);
  });

  it.each([
    ["Shift-Tab", key("Tab", { shiftKey: true })],
    ["a key of an IME composition", key("Enter", { isComposing: true })],
  ])("leaves %s to the editor", (_name, event) => {
    const { view } = headlessEditor({
      extensions: popup({ accept: () => true }),
    });
    expect(popupTakesKey(event, view)).toBe(false);
  });

  it("takes no key while the editor composes", () => {
    const editor = headlessEditor({
      extensions: popup({ accept: () => true }),
    });
    editor.compose(true);
    expect(popupTakesKey(key("Tab"), editor.view)).toBe(false);
    expect(popupTakesKey(key("Escape"), editor.view)).toBe(false);
  });
});

describe("the completion list", () => {
  it("stays on the screen while it updates for the next character", () => {
    const updating = { status: "pending", selected: null } as const;
    const open = listOnScreen(false, { status: "active", selected: 0 });
    expect(open).toBe(true);
    expect(listOnScreen(open, updating)).toBe(true);
    expect(listOnScreen(open, { status: null, selected: null })).toBe(false);
  });

  it("leaves Escape alone while the first list loads", () => {
    const { view } = headlessEditor({
      extensions: filterExpressionCompletion(() => null),
    });
    startCompletion(view);
    expect(completionStatus(view.state)).toBe("pending");
    expect(popupTakesKey(key("Escape"), view)).toBe(false);
  });
});

describe("a host that owns the keys", () => {
  function held() {
    const holds: { keys: FieldPopupKeys; released: boolean }[] = [];
    let plugin!: HostHold;
    const editor = headlessEditor(
      {
        extensions: [
          popup({ accept: () => true }),
          fieldPopupKeyHost.of((keys) => {
            const hold = { keys, released: false };
            holds.push(hold);
            return () => {
              hold.released = true;
            };
          }),
        ],
      },
      [(view) => (plugin = new HostHold(view))],
    );
    return {
      editor,
      holds,
      focusEvent: () => plugin.sync(),
      standing: () => holds.filter((hold) => !hold.released),
    };
  }

  it("holds them from the focus until the popup closes", () => {
    const { editor, holds, standing } = held();
    expect(standing()).toHaveLength(0);
    editor.moveFocus(true);
    editor.type("e");
    expect(holds).toHaveLength(1);
    expect(standing()).toHaveLength(1);
    expect(holds[0]!.keys.close()).toBe(true);
    expect(standing()).toHaveLength(0);
  });

  it.each([
    ["the editor loses the focus", "blur"],
    ["the editor goes", "destroy"],
  ])("gives them back when %s", (_name, how) => {
    const { editor, standing } = held();
    editor.moveFocus(true);
    expect(standing()).toHaveLength(1);
    if (how === "blur") editor.moveFocus(false);
    else editor[Symbol.dispose]();
    expect(standing()).toHaveLength(0);
  });

  it("takes them again on the next focus, after the host let go of them on its own", () => {
    const { editor, focusEvent, standing } = held();
    editor.moveFocus(true);
    const [first] = standing();
    first!.released = true;
    first!.keys.released();

    focusEvent();
    const [again] = standing();
    expect(again?.keys).not.toBe(first!.keys);
    expect(again!.keys.accept()).toBe(true);
  });
});
