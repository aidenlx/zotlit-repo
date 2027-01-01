import type { NewAnnotationKey } from "#core/unsent-annotation/new-key.ts";

import { editorApp } from "@zotlit/obsidian-kit/__fixtures__/editor-app.ts";
import { dispatchKey } from "@zotlit/obsidian-kit/__fixtures__/keymap.ts";

import type { TextDraft } from "#obsidian/pdf-annotation-editor/reader-surface-state.ts";
import {
  createTextDraftArea,
  placeTextDraft,
  removeTextDraftArea,
} from "#obsidian/pdf-annotation-editor/text-draft.ts";

export interface TextDraftReport {
  readonly box: Readonly<
    Record<"width" | "height" | "font-size" | "scale", number>
  >;
  readonly scopes: {
    readonly before: number;
    readonly focused: number;
    readonly left: number;
    readonly removed: number;
  };
  readonly escape: Readonly<
    Record<
      "composing" | "plain",
      { readonly finished: number; readonly taken: boolean }
    >
  >;
}

const DRAFT: TextDraft = {
  kind: "text-draft",
  key: "NEWTEXT2" as NewAnnotationKey,
  pageIndex: 0,
  fontSize: 10,
  color: "#ffd400",
  rotation: 0,
  box: [100, 660, 200, 700],
  text: "aa b",
  step: "typing",
};

export function run(): TextDraftReport {
  const app = editorApp();
  let finished = 0;
  const open = () =>
    document.body.appendChild(
      createTextDraftArea(
        document,
        { input: () => {}, finish: () => finished++ },
        app,
      ),
    );
  const area = open();
  placeTextDraft(
    area,
    {
      viewport: {
        viewBox: [24, 36, 588, 756],
        userUnit: 2,
        scale: 3,
        rotation: 0,
        width: 564 * 6,
        height: 720 * 6,
        transform: [6, 0, 0, -6, -24 * 6, 756 * 6],
        convertToViewportPoint: (x, y) => [(x - 24) * 6, (756 - y) * 6],
      },
    },
    {
      draft: DRAFT,
      font: { family: "Inter", measure: (text) => text.length },
    },
  );
  const css = (name: string) =>
    Number.parseFloat(area.style.getPropertyValue(`--zt-text-draft-${name}`));
  const before = app.scopes.length;
  area.focus();
  const focused = app.scopes.length;
  const press = (init: KeyboardEventInit) => {
    const count = finished;
    const { defaultPrevented } = dispatchKey(
      app.scopes.at(-1) ?? app.scope,
      { key: "Escape", ...init },
      area,
    );
    return { finished: finished - count, taken: defaultPrevented };
  };
  const escape = { composing: press({ isComposing: true }), plain: press({}) };
  area.blur();
  const left = app.scopes.length;
  const second = open();
  second.focus();
  removeTextDraftArea(second);
  return {
    box: {
      width: css("width"),
      height: css("height"),
      "font-size": css("font-size"),
      scale: css("scale"),
    },
    scopes: { before, focused, left, removed: app.scopes.length },
    escape,
  };
}
