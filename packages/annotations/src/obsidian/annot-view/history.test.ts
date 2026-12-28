// @vitest-environment happy-dom

import type { HistoryDirection } from "#obsidian/annotation-repository/service.ts";
import { Scope } from "obsidian";
import { afterEach, describe, expect, it } from "vitest";

import { mountCardHistoryKeys } from "./history.ts";

import { dispatchKey } from "#__fixtures__/pdf-annotation-editor.ts";

function setup(isMacOS = false) {
  const scope = new Scope();
  const stepped: HistoryDirection[] = [];
  const keys = mountCardHistoryKeys(scope, (d) => stepped.push(d), {
    isMacOS,
  });
  const behind: string[] = [];
  scope.register(null, null, (event) => {
    behind.push(event.key);
  });
  const card = document.body.appendChild(document.createElement("div"));
  card.className = "zt-annot-card";
  card.tabIndex = -1;
  const control = card.appendChild(document.createElement("button"));
  const comment = card.appendChild(document.createElement("textarea"));
  const header = document.body.appendChild(document.createElement("div"));
  return {
    behind,
    card,
    comment,
    control,
    header,
    keys,
    stepped,
    key(init: KeyboardEventInit, target: EventTarget = card) {
      return dispatchKey(scope, init, target);
    },
    [Symbol.dispose]() {
      keys[Symbol.dispose]();
      card.remove();
      header.remove();
    },
  };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("the Annotation History keys on a card", () => {
  it("steps once for a held key", () => {
    using h = setup();

    h.key({ key: "z", ctrlKey: true });
    h.key({ key: "z", ctrlKey: true, repeat: true });
    h.key({ key: "z", ctrlKey: true, repeat: true });

    expect(h.stepped).toEqual(["undo"]);
  });

  it("steps after a press that removed the control with the focus", () => {
    using h = setup();

    h.key({ key: "z", ctrlKey: true }, document.body);
    h.key({ key: "z", ctrlKey: true }, h.header);

    expect(h.stepped).toEqual(["undo"]);
  });

  it("leaves the key to a card's comment editor", () => {
    using h = setup();

    const event = h.key({ key: "z", ctrlKey: true }, h.comment);

    expect([h.stepped, h.behind, event.defaultPrevented]).toEqual([
      [],
      ["z"],
      false,
    ]);
  });
});
