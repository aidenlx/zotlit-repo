// @vitest-environment happy-dom
import type { GraphEngine, GraphOptions } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { settingsOf } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { ToggleComponent } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { forwardLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";

import type { ToggleRow, ToggleRowTarget } from "./rows.ts";
import { installToggleRow, toggleRowTarget } from "./rows.ts";

import { FakeControlSection } from "#__fixtures__/graph-citations/test-double.ts";

const warn = vi.hoisted(() =>
  vi.fn<
    (message: string, properties: Readonly<Record<string, unknown>>) => void
  >(),
);
let forwarding: Disposable;
beforeEach(() => {
  forwarding = forwardLogRecords((record) => {
    if (record.level === "warning") warn(record.rawMessage, record.properties);
  });
});
afterEach(() => forwarding[Symbol.dispose]());

const ROW: ToggleRow = {
  key: "zotlit-pandoc-citations",
  name: "Pandoc citations",
  tooltip: "Draw an edge from each note to the works it cites.",
  defaultValue: true,
};

function fixture(
  options: { engine?: GraphOptions; saved?: GraphOptions } = {},
) {
  const section = new FakeControlSection();
  const engine = {
    options: options.engine ?? {},
    render: vi.fn(),
    onOptionsChange: vi.fn(),
  };
  const target: ToggleRowTarget = {
    engine,
    section,
    saved: options.saved ?? null,
  };
  return {
    target,
    engine,
    section,
    row: () => settingsOf(section.childrenEl)[0],
    toggle: () =>
      settingsOf(section.childrenEl)[0]!.components[0] as ToggleComponent,
  };
}

describe("installToggleRow", () => {
  it("starts at the value the graph saved before the row existed", () => {
    const { target, engine, toggle } = fixture({
      saved: { "zotlit-pandoc-citations": false, showTags: true },
    });

    using _row = installToggleRow(target, ROW);

    expect(toggle().getValue()).toBe(false);
    expect(engine.options).toEqual({ "zotlit-pandoc-citations": false });
  });

  it("writes, re-renders, and saves when the user changes it", () => {
    const { target, engine, toggle } = fixture();
    using _row = installToggleRow(target, ROW);

    toggle().toggle(false);

    expect(engine.options["zotlit-pandoc-citations"]).toBe(false);
    expect(engine.render).toHaveBeenCalledOnce();
    expect(engine.onOptionsChange).toHaveBeenCalledOnce();
  });
});

describe("toggleRowTarget", () => {
  it("answers null when the build moved a member, and reports it once per section", () => {
    const engine: GraphEngine = {};
    engine.options = {};
    engine.render = vi.fn();

    expect(
      toggleRowTarget(engine, { section: "filter", saved: null }),
    ).toBeNull();
    expect(
      toggleRowTarget(engine, { section: "filter", saved: null }),
    ).toBeNull();
    expect(
      toggleRowTarget(engine, { section: "display", saved: null }),
    ).toBeNull();

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls.map(([, context]) => context.section)).toEqual([
      "filter",
      "display",
    ]);
  });
});
