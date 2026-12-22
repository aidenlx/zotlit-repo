// @vitest-environment happy-dom
import type { GraphEngine, GraphOptions } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { forwardLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { installGroupsButton } from "./groups.ts";
import { GraphNodeColors } from "./node-color.ts";

import {
  FakeColorGroupSection,
  isColorGroups,
} from "#__fixtures__/graph-citations/test-double.ts";
import { themeStatesNothing } from "#__fixtures__/graph-citations/test-stub.ts";

const DEFAULT_COLOR = { a: 1, rgb: 0xe8622c };

const warn = vi.hoisted(() => vi.fn());
let forwarding: Disposable;
beforeEach(() => {
  forwarding = forwardLogRecords((record) => {
    if (record.level === "warning") warn(record.rawMessage, record.properties);
  });
});
afterEach(() => forwarding[Symbol.dispose]());

const OTHER_GROUP = { query: "tag:#paper", color: { a: 1, rgb: 0x00ff00 } };

afterEach(() => {
  themeStatesNothing();
  document.body.classList.remove("theme-dark");
});

function fixture() {
  const section = new FakeColorGroupSection();
  section.setColorQueries([]);
  const setOptions = vi.fn((options: GraphOptions) => {
    const groups = options.colorGroups;
    if (isColorGroups(groups)) section.setColorQueries(groups);
  });
  const engine = stubService<GraphEngine>("GraphEngine", {
    colorGroupOptions: section,
    setOptions,
  });
  return {
    engine,
    section,
    setOptions,
    button: () =>
      section.childrenEl.querySelector<HTMLButtonElement>(
        ".graph-color-button-container:last-child button",
      )!,
  };
}

describe("installGroupsButton", () => {
  it("adds one literature notes group, through the engine's set-options path", () => {
    const { engine, section, button, setOptions } = fixture();
    using _button = installGroupsButton(engine, new GraphNodeColors());

    button().click();

    expect(setOptions).toHaveBeenCalledWith({
      colorGroups: [{ query: '["zotero-key"]', color: DEFAULT_COLOR }],
    });
    expect(section.getColoredQueries()).toEqual([
      { query: '["zotero-key"]', color: DEFAULT_COLOR },
    ]);
  });

  it("does nothing on a second press, and leaves the groups the user has", () => {
    const { engine, section, button, setOptions } = fixture();
    section.setColorQueries([OTHER_GROUP]);
    using _button = installGroupsButton(engine, new GraphNodeColors());
    button().click();
    const added = section.getColoredQueries();

    button().click();

    expect(setOptions).toHaveBeenCalledOnce();
    expect(section.getColoredQueries()).toEqual(added);
    expect(added).toEqual([
      OTHER_GROUP,
      { query: '["zotero-key"]', color: DEFAULT_COLOR },
    ]);
  });
});
