import { defaultKeymap } from "@codemirror/commands";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { expect, it } from "vitest";

import type { HeadlessEditor } from "./__fixtures__.ts";
import { headlessEditor } from "./__fixtures__.ts";
import { applyTemplateCompletion } from "./completion.ts";
import { liquidTemplate } from "./liquid.ts";
import { templatePairing } from "./pairing.ts";
import { suggestions } from "./suggestions.ts";

function editor(
  source = "",
  language: "liquid" | "eta" = "liquid",
  mode?: "expression",
) {
  return headlessEditor({
    doc: source,
    selection: { anchor: source.length },
    extensions: [
      templatePairing(() => ({ language, mode })),
      keymap.of(defaultKeymap),
    ],
  });
}

function snapshot({ view }: HeadlessEditor) {
  const { doc, selection } = view.state;
  return `${doc.sliceString(0, selection.main.head)}|${doc.sliceString(selection.main.head)}`;
}

it.each([
  ["liquid", "{{", "{{ | }}"],
  ["liquid", "{%", "{% | %}"],
  ["eta", "<%", "<% | %>"],
] as const)(
  "pairs %s %s after the complete opener",
  (language, opening, expected) => {
    using e = editor("", language);
    e.type(opening[0]!);
    expect(snapshot(e)).toBe(`${opening[0]}|`);
    e.type(opening[1]!);
    expect(snapshot(e)).toBe(expected);
  },
);

it("skips and deletes generated pairs while preserving existing closing text", () => {
  using e = editor();
  e.type("{");
  e.type("{");
  e.type("value");
  e.type("}");
  expect(snapshot(e)).toBe("{{ value }|}");
  e.type("}");
  expect(snapshot(e)).toBe("{{ value }}|");
  using existing = editor("{{ value }}");
  existing.view.dispatch({ selection: { anchor: 8 } });
  existing.type("}");
  expect(snapshot(existing)).toBe("{{ value}| }}");
  using empty = editor();
  empty.type("{");
  empty.type("%");
  expect(empty.press("Backspace")).toBe(true);
  expect(snapshot(empty)).toBe("|");
});

it("pairs expression brackets while leaving strings, comments, and raw content literal", () => {
  for (const source of [
    "{% raw %}\n{",
    "{% comment %}\n{",
    "{{ ' {",
    "{% # {",
    "{% liquid\n comment\n {",
  ]) {
    using e = editor(source);
    e.type("{");
    expect(snapshot(e)).toBe(`${source}{|`);
  }
  using eta = editor('<%= "%> <', "eta");
  eta.type("%");
  expect(snapshot(eta)).toBe('<%= "%> <%|');
  using fence = editor("```\n{");
  fence.type("{");
  expect(snapshot(fence)).toBe("```\n{{ | }}");
  using expression = editor("", "liquid", "expression");
  expression.type("(");
  expression.type("[");
  expression.type('"');
  expect(snapshot(expression)).toBe('(["|"])');
  expression.type("{");
  expect(snapshot(expression)).toBe('(["{|"])');
});

it("reflows fresh opening markers while keeping expression minus ordinary", () => {
  using liquid = editor();
  liquid.type("{");
  liquid.type("{");
  liquid.type("-");
  expect(snapshot(liquid)).toBe("{{- | }}");
  using eta = editor("", "eta");
  eta.type("<");
  eta.type("%");
  eta.type("-");
  eta.type("=");
  expect(snapshot(eta)).toBe("<%-= | %>");
  eta.type("-");
  eta.type("1");
  expect(snapshot(eta)).toBe("<%-= -1| %>");
});

it.each(["liquid", "eta"] as const)(
  "retains only generated closers after %s completion",
  (language) => {
    const open = language === "eta" ? "<%=" : "{{";
    const close = language === "eta" ? "%>" : "}}";
    for (const existing of [false, true]) {
      using e = editor(`${open} zt.ti${existing ? ` ${close}` : ""}`, language);
      e.view.dispatch({ selection: { anchor: open.length + 6 } });
      const result = suggestions(
        e.view.state.doc.toString(),
        e.view.state.selection.main.head,
        { root: "note", partials: [], language },
      )!;
      applyTemplateCompletion(
        e.view,
        result,
        result.options.find((option) => option.label === "title")!,
      );
      expect(snapshot(e)).toBe(`${open} zt.title ${close}|`);
      e.view.dispatch({ selection: { anchor: open.length + 9 } });
      e.type(close[0]!);
      expect(snapshot(e)).toBe(
        existing
          ? `${open} zt.title${close[0]}| ${close}`
          : `${open} zt.title ${close[0]}|${close[1]}`,
      );
    }
  },
);

it("recognizes delimiters and call brackets supplied by explicit snippets", () => {
  using managed = editor("{% man");
  const result = suggestions("{% man", 6, { root: "note", partials: [] })!;
  applyTemplateCompletion(
    managed.view,
    result,
    result.options.find((option) => option.label === "managed")!,
  );
  expect(snapshot(managed)).toBe("{% managed %}\n|\n{% endmanaged %}");
  managed.view.dispatch({ selection: { anchor: 10 } });
  managed.type("%");
  expect(snapshot(managed)).toBe("{% managed %|}\n\n{% endmanaged %}");
  using helper = editor("<%~ renderA", "eta");
  const helpers = suggestions("<%~ renderA", 11, {
    root: "note",
    partials: [],
    language: "eta",
  })!;
  applyTemplateCompletion(helper.view, helpers, helpers.options[0]!);
  expect(snapshot(helper)).toBe("<%~ renderAnnotation(|annotation)");
  helper.view.dispatch({
    selection: { anchor: helper.view.state.doc.length - 1 },
  });
  helper.type(")");
  expect(snapshot(helper)).toBe("<%~ renderAnnotation(annotation)|");
});

it("preserves generated closers through scalar and object completion", () => {
  using e = editor();
  e.type("{");
  e.type("{");
  e.type("zt.cre");
  const objects = suggestions(
    e.view.state.doc.toString(),
    e.view.state.selection.main.head,
    { root: "note", partials: [] },
  )!;
  applyTemplateCompletion(
    e.view,
    objects,
    objects.options.find((option) => option.label === "creators")!,
  );
  expect(snapshot(e)).toBe("{{ zt.creators.| }}");
  e.view.dispatch({
    changes: { from: 3, to: 15, insert: "zt.ti" },
    selection: { anchor: 8 },
  });
  const fields = suggestions(e.view.state.doc.toString(), 8, {
    root: "note",
    partials: [],
  })!;
  applyTemplateCompletion(
    e.view,
    fields,
    fields.options.find((option) => option.label === "title")!,
  );
  e.view.dispatch({ selection: { anchor: 11 } });
  e.type("}");
  e.type("}");
  expect(snapshot(e)).toBe("{{ zt.title }}|");
});

it("leaves paste, composition, selections, and multiple cursors to normal editing", () => {
  using e = editor();
  e.view.dispatch({
    changes: { from: 0, insert: "{{  }}" },
    selection: { anchor: 3 },
    userEvent: "input.paste",
  });
  e.type("}");
  expect(snapshot(e)).toBe("{{ }| }}");
  using ime = editor("{");
  ime.compose(true);
  ime.type("{");
  expect(snapshot(ime)).toBe("{{|");
  using selection = editor("{word");
  selection.view.dispatch({ selection: { anchor: 1, head: 5 } });
  selection.type("{");
  expect(snapshot(selection)).toBe("{{|");
  using multi = headlessEditor({
    doc: "{ {",
    selection: EditorSelection.create([
      EditorSelection.cursor(1),
      EditorSelection.cursor(3),
    ]),
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      liquidTemplate,
      templatePairing(),
    ],
  });
  const { view } = multi;
  const insert = () =>
    view.state.update(
      view.state.changeByRange((range) => ({
        changes: { from: range.from, insert: "%" },
        range: EditorSelection.cursor(range.from + 1),
      })),
    );
  expect(
    view.state
      .facet(EditorView.inputHandler)
      .some((handler) => handler(view, 1, 1, "%", insert)),
  ).toBe(false);
});

it("keeps an escaped quote inside its generated string", () => {
  using e = editor("", "liquid", "expression");
  e.type('"');
  e.type("word\\");
  e.type('"');
  expect(snapshot(e)).toBe('"word\\"|"');
  e.type('"');
  expect(snapshot(e)).toBe('"word\\""|');
});

it("wraps selected source in a padded Eta tag", () => {
  using e = editor("title", "eta");
  e.view.dispatch({ selection: EditorSelection.range(0, 5) });
  e.type("<");
  e.type("%");
  expect(e.view.state.doc.toString()).toBe("<% title %>");
  expect(
    e.view.state.sliceDoc(
      e.view.state.selection.main.from,
      e.view.state.selection.main.to,
    ),
  ).toBe("title");
});
