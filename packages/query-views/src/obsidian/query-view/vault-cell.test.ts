import { describe, expect, it, vi } from "vitest";

import {
  onVaultChange,
  shownVaultText,
  vaultActivation,
  vaultCheckboxModel,
  vaultEditable,
  vaultState,
  vaultText,
} from "./vault-cell.tsx";

describe("vaultState and vaultText", () => {
  it.each([
    [{ note: false } as const, "no-note", ""],
    [{ note: true, value: null } as const, "empty", ""],
    [{ note: true, value: "reading" } as const, "value", "reading"],
  ])("presents %o as %s", (value, state, text) => {
    expect(vaultState(value)).toBe(state);
    expect(vaultText(value)).toBe(text);
  });
});

it.each([
  ["date", "2024-05-01", "DateValue(2024-05-01)"],
  ["datetime", "2024-05-01T10:30", "DateValue(2024-05-01T10:30:00)"],
  ["date", "next week", "next week"],
  ["text", "2024-05-01", "2024-05-01"],
] as const)(
  "shows a date property in the format of Obsidian: %s %s",
  (type, value, shown) => {
    expect(shownVaultText(type, { note: true, value })).toBe(shown);
  },
);

describe("onVaultChange", () => {
  it("reports note and frontmatter changes until it unsubscribes", () => {
    const listeners = new Map<string, () => void>();
    const off = vi.fn();
    const listener = vi.fn();
    const stop = onVaultChange(
      {
        on: (event, registered) => {
          listeners.set(event, registered);
          return off;
        },
      },
      listener,
    );

    listeners.get("changed")!();
    listeners.get("frontmatter-changed")!();
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    expect(off).toHaveBeenCalledTimes(2);
  });
});

describe("vaultActivation", () => {
  it("opens editable fields, writes a new checkbox true, and leaves blocked cells alone", () => {
    expect(
      vaultActivation({
        type: "text",
        hasNote: true,
        editable: true,
        editing: false,
      }),
    ).toBe("edit");
    expect(
      vaultActivation({
        type: "checkbox",
        hasNote: false,
        editable: true,
        editing: false,
      }),
    ).toBe("write-true");
    expect(
      vaultActivation({
        type: "checkbox",
        hasNote: true,
        editable: true,
        editing: false,
      }),
    ).toBe("none");
    expect(
      vaultActivation({
        type: "text",
        hasNote: true,
        editable: false,
        editing: false,
      }),
    ).toBe("none");
    expect(
      vaultActivation({
        type: "text",
        hasNote: true,
        editable: true,
        editing: true,
      }),
    ).toBe("none");
  });
});

describe("vaultEditable", () => {
  it("offers no edit for an Item with no note while the host cannot create one", () => {
    expect(
      vaultEditable({ managed: false, hasNote: false, canCreate: false }),
    ).toBe(false);
    expect(
      vaultEditable({ managed: false, hasNote: false, canCreate: true }),
    ).toBe(true);
    expect(
      vaultEditable({ managed: false, hasNote: true, canCreate: false }),
    ).toBe(true);
    expect(
      vaultEditable({ managed: true, hasNote: true, canCreate: true }),
    ).toBe(false);
  });
});

describe("vaultCheckboxModel", () => {
  it.each([
    {
      current: undefined,
      checked: false,
      indeterminate: true,
      ariaChecked: "mixed",
      next: true,
    },
    {
      current: null,
      checked: false,
      indeterminate: true,
      ariaChecked: "mixed",
      next: true,
    },
    {
      current: false,
      checked: false,
      indeterminate: false,
      ariaChecked: false,
      next: true,
    },
    {
      current: true,
      checked: true,
      indeterminate: false,
      ariaChecked: true,
      next: false,
    },
  ] as const)(
    "presents $current as checked $checked, indeterminate $indeterminate and aria $ariaChecked, then writes $next",
    ({ current, checked, indeterminate, ariaChecked, next }) => {
      expect(vaultCheckboxModel(current)).toEqual({
        checked,
        indeterminate,
        ariaChecked,
        next,
      });
    },
  );
});
