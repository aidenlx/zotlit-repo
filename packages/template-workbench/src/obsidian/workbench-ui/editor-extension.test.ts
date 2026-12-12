// @vitest-environment happy-dom
import { forceParsing } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorState, StateField } from "@codemirror/state";
import type { Tooltip } from "@codemirror/view";
import { EditorView, showTooltip } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";

import { windowMigration } from "@zotlit/obsidian-kit/__fixtures__/window-migration.ts";
import { PINNED_POPOVER_BODY } from "@zotlit/obsidian-kit/components/pinned-popover.tsx";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";

import { codePane, popoverTooltips } from "./editor-extension.ts";

import {
  eta,
  jsonRule,
  liquidTemplate,
  templateHighlighting,
} from "#core/language/index.ts";

let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
  Reflect.deleteProperty(navigator, "clipboard");
});

function mount(doc: string, language: Extension) {
  view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [language, templateHighlighting],
    }),
    parent: document.body,
  });
  forceParsing(view, view.state.doc.length, Infinity);
  return view;
}

function texts(editor: EditorView, hook: string): string[] {
  return [...editor.contentDOM.querySelectorAll(`.${hook}`)].map(
    (element) => element.textContent,
  );
}

describe("template token hooks", () => {
  it("names each kind of Liquid token by its public class", () => {
    const editor = mount(
      '{%- if zt.notes.size > 0 -%}{{ zt.title | map: "x", 2 }}{% endif %}',
      liquidTemplate,
    );
    expect(texts(editor, themeHook.templateDelimiter)).toEqual([
      "{%-",
      "-%}",
      "{{",
      "}}",
      "{%",
      "%}",
    ]);
    expect(texts(editor, themeHook.templateKeyword)).toEqual(["if", "endif"]);
    expect(texts(editor, themeHook.templateVariable)).toEqual(["zt", "zt"]);
    expect(texts(editor, themeHook.templateProperty)).toEqual([
      "notes",
      "size",
      "title",
    ]);
    expect(texts(editor, themeHook.templateFilter)).toEqual(["map"]);
    expect(texts(editor, themeHook.templateString)).toEqual(['"x"']);
    expect(texts(editor, themeHook.templateValue)).toEqual(["0", "2"]);
    expect(texts(editor, themeHook.templateOperator)).toEqual([
      ".",
      ".",
      ">",
      ".",
    ]);
    expect(texts(editor, themeHook.templatePunctuation)).toEqual([
      "|",
      ":",
      ",",
    ]);
  });

  it("colors a ZotLit block tag and its closer, which the parser refuses", () => {
    const editor = mount("{% bq %}x{%- endbq -%}", liquidTemplate);
    expect(texts(editor, themeHook.templateDelimiter)).toEqual([
      "{%",
      "%}",
      "{%-",
      "-%}",
    ]);
    expect(texts(editor, themeHook.templateKeyword)).toEqual(["bq", "endbq"]);
  });

  it("keeps an incomplete Liquid output on the parser's token path", () => {
    const editor = mount("{{ zt", liquidTemplate);
    expect(texts(editor, themeHook.templateDelimiter)).toEqual(["{{"]);
    expect(texts(editor, themeHook.templateVariable)).toEqual(["zt"]);
    expect(texts(editor, themeHook.templateKeyword)).toEqual([]);
  });

  it("marks a Liquid comment and leaves the prose between tags bare", () => {
    const editor = mount(
      "Plain {% comment %}x{% endcomment %}",
      liquidTemplate,
    );
    expect(texts(editor, themeHook.templateComment)).toEqual(["x"]);
    const plain = editor.contentDOM.querySelector(".cm-line")!.firstChild!;
    expect(plain.nodeType).toBe(Node.TEXT_NODE);
    expect(plain.textContent).toBe("Plain ");
  });

  it("names Eta delimiters and keeps tag bodies plain", () => {
    const editor = mount("<%= it.title.toUpperCase() %>", eta);
    expect(texts(editor, themeHook.templateDelimiter)).toEqual(["<%=", "%>"]);
    expect(texts(editor, themeHook.templateVariable)).toEqual([]);
    expect(texts(editor, themeHook.templateProperty)).toEqual([]);
    expect(texts(editor, themeHook.templateFilter)).toEqual([]);
  });

  it("names JSON keys and values in a rule", () => {
    const editor = mount('{"key": "title", "n": 1, "on": true}', jsonRule);
    expect(texts(editor, themeHook.templateDelimiter)).toEqual(["{", "}"]);
    expect(texts(editor, themeHook.templateProperty)).toEqual([
      '"key"',
      '"n"',
      '"on"',
    ]);
    expect(texts(editor, themeHook.templateString)).toEqual(['"title"']);
    expect(texts(editor, themeHook.templateValue)).toEqual(["1", "true"]);
  });
});

function codePaneEditor(doc: string) {
  const editor = new EditorView({
    state: EditorState.create({ doc, extensions: [codePane] }),
    parent: document.body,
  });
  let open = true;
  const close = () => {
    if (open) editor.destroy();
    open = false;
  };
  return { editor, close, [Symbol.dispose]: close };
}

describe("code panes", () => {
  it("moves editor styles to its new document and releases the native listener", () => {
    using host = windowMigration();
    using pane = codePaneEditor("{{ zt.title }}");
    const { editor } = pane;
    const state = editor.state;
    const destination = document.implementation.createHTMLDocument();
    const setRoot = vi.spyOn(editor, "setRoot");
    const measure = vi.spyOn(editor, "requestMeasure");
    host.move({ document: destination } as Window);
    expect(setRoot).toHaveBeenCalledWith(destination);
    expect(measure).toHaveBeenCalled();
    expect(editor.state).toBe(state);
    pane.close();
    expect(host.release).toHaveBeenCalledOnce();
  });

  it("takes the document it stands in as its root when it takes focus, though no move was told", () => {
    using _host = windowMigration();
    using pane = codePaneEditor("{{ zt.title }}");
    const { editor } = pane;
    const destination = document.implementation.createHTMLDocument();
    destination.body.append(editor.dom);
    editor.contentDOM.dispatchEvent(new FocusEvent("focus"));
    expect(editor.root).toBe(destination);
  });

  it("copies in a popout without moving focus through a fallback textarea", () => {
    using host = windowMigration();
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    using pane = codePaneEditor("alpha beta");
    const view = pane.editor;
    frame.contentDocument!.body.append(view.dom);
    host.move(frame.contentWindow!);
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    view.focus();

    const copy = new Event("copy", { bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(copy);

    expect(copy.defaultPrevented).toBe(true);
    expect(writeText).toHaveBeenCalledWith("alpha");
    expect(frame.contentDocument!.activeElement).toBe(view.contentDOM);
    expect(frame.contentDocument!.querySelector("textarea")).toBeNull();
    frame.remove();
  });
});

describe("expression tooltips", () => {
  const hint = document.createElement("div");
  const hinted = StateField.define<Tooltip>({
    create: () => ({ pos: 0, create: () => ({ dom: hint }) }),
    update: (tooltip) => tooltip,
    provide: (field) => showTooltip.from(field),
  });

  function expressionEditor(parent?: HTMLElement) {
    view = new EditorView({
      state: EditorState.create({
        doc: "zt.title",
        extensions: [popoverTooltips, hinted],
      }),
      parent,
    });
    return view;
  }

  it("draws a tooltip in the popover that holds the editor, past the editor's own box", async () => {
    const popover = document.createElement("div");
    popover.className = PINNED_POPOVER_BODY;
    document.body.append(popover);
    const editor = expressionEditor(popover);
    await Promise.resolve();
    expect(editor.dom.contains(hint)).toBe(false);
    expect(popover.contains(hint)).toBe(true);
    popover.remove();
  });

  it("draws a tooltip in the popover that an editor built outside the page joins later", async () => {
    const popover = document.createElement("div");
    popover.className = PINNED_POPOVER_BODY;
    document.body.append(popover);
    const editor = expressionEditor();
    await Promise.resolve();
    popover.append(editor.dom);
    editor.dispatch({});
    await vi.waitFor(() => {
      expect(popover.contains(hint)).toBe(true);
      expect(editor.dom.contains(hint)).toBe(false);
    });
    popover.remove();
  });

  it("draws a tooltip in the body of the window the editor moved to", async () => {
    using host = windowMigration();
    const editor = expressionEditor(document.body);
    await Promise.resolve();
    const destination = document.implementation.createHTMLDocument();
    destination.body.append(editor.dom);
    host.move({ document: destination } as Window);
    await Promise.resolve();
    expect(destination.body.contains(hint)).toBe(true);
    expect(editor.dom.contains(hint)).toBe(false);
  });
});
