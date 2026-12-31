// @vitest-environment happy-dom
import { Option } from "effect";
import { Keymap, Menu } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CitationHoverRequest } from "./citation.ts";
import {
  attachCitationNavigation,
  attachClosedCitationGestures,
  clickWikilinkCitation,
  hoverWikilinkCitation,
} from "./citation.ts";
import type { HoverPreferences } from "./hover.ts";
import { CITEKEY_HOVER_SOURCE, hoverPreferences } from "./hover.ts";
import type { CitedWork, NavigationPane } from "./intent.ts";
import type { GestureSurface } from "./shell.ts";

import { defaults } from "#__fixtures__/settings.ts";

const menuMock = Menu as typeof Menu & {
  instances: {
    items: { title: string; click: () => void }[];
    sections: string[];
    parentEl: HTMLElement | null;
    mouseEvent: MouseEvent | null;
  }[];
};

const work = (citekey: string, label: string): CitedWork => ({
  citekey,
  label,
});

type HoverLink = Record<string, unknown>;

function citation(
  works: readonly CitedWork[],
  where: GestureSurface = { surface: "reading" },
  hover: HoverPreferences = hoverPreferences(defaults),
) {
  const element = document.createElement("span");
  const opened: [citekey: string, pane: NavigationPane][] = [];
  const requests: CitationHoverRequest[] = [];
  const links: [event: string, link: HoverLink][] = [];
  const menus: [event: string, menu: unknown, info: unknown][] = [];
  const navigation = {
    works,
    where,
    open: (citekey: string, pane: NavigationPane) =>
      opened.push([citekey, pane]),
    showPopover: Option.some((request: CitationHoverRequest) =>
      requests.push(request),
    ),
    hoverPreferences: () => hover,
    hoverNotePath: (citekey: string) =>
      citekey === "doe2024" ? "lit/doe2024.md" : null,
    workspace: {
      trigger: (event: string, menu: unknown, info: unknown) =>
        menus.push([event, menu, info]),
    },
    hoverTarget: () => ({
      workspace: {
        trigger: (event: string, link: HoverLink) => links.push([event, link]),
      },
      hoverParent: { hoverPopover: null },
      sourcePath: "draft.md",
    }),
  };
  return { element, opened, requests, links, menus, navigation };
}

function attach(
  works: readonly CitedWork[],
  where: GestureSurface = { surface: "reading" },
) {
  const parts = citation(works, where);
  attachCitationNavigation(parts.element, parts.navigation);
  return parts;
}

beforeEach(() => {
  menuMock.instances = [];
});

describe("attachCitationNavigation", () => {
  it("opens the single work through the shared navigation flow", () => {
    const { element, opened } = attach([work("doe2024", "Doe (2024)")]);

    element.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );

    expect(opened).toEqual([["doe2024", false]]);
  });

  it("shows the existing item menu for a multi-work Citation under the citation", () => {
    const { element, opened, menus, navigation } = attach([
      work("doe2024", "Doe (2024)"),
      work("smith2025", "Smith (2025)"),
    ]);

    element.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );

    const menu = menuMock.instances[0];
    expect(menu?.items.map((item) => item.title)).toEqual([
      "Doe (2024)",
      "Smith (2025)",
    ]);
    expect(menu?.sections).toEqual(["open", ""]);
    expect(menu?.parentEl).toBe(element);
    expect(menu?.mouseEvent).toBeNull();
    expect(menus).toEqual([
      ["zotlit:cited-works-menu", menu, { works: navigation.works }],
    ]);
    expect(opened).toEqual([]);
    menu?.items[1]?.click();
    expect(opened).toEqual([["smith2025", false]]);
  });

  it("shows the popover of every work the citation names", () => {
    const { element, requests, navigation } = attach([
      work("doe2024", "Doe (2024)"),
      work("smith2025", "Smith (2025)"),
    ]);
    const event = new MouseEvent("mouseover", { bubbles: true });

    element.dispatchEvent(event);

    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual({
      event,
      targetEl: element,
      hoverParent: { hoverPopover: null },
      sourcePath: "draft.md",
      works: [work("doe2024", "Doe (2024)"), work("smith2025", "Smith (2025)")],
      open: navigation.open,
    });
  });
});

describe("attachCitationNavigation under Page preview", () => {
  const preview: HoverPreferences = {
    ...hoverPreferences(defaults),
    action: "page-preview",
  };

  function previewing(works: readonly CitedWork[]) {
    const parts = citation(works, { surface: "reading" }, preview);
    attachCitationNavigation(parts.element, parts.navigation);
    return parts;
  }

  it("asks the Page preview core plugin for the one note the citation names", () => {
    const { element, links, requests } = previewing([
      work("doe2024", "Doe (2024)"),
    ]);
    const event = new MouseEvent("mouseover", { bubbles: true });

    element.dispatchEvent(event);

    expect(requests).toEqual([]);
    expect(links).toHaveLength(1);
    expect(links[0]?.[0]).toBe("hover-link");
    expect(links[0]?.[1]).toEqual({
      event,
      hoverParent: { hoverPopover: null },
      targetEl: element,
      linktext: "lit/doe2024.md",
      sourcePath: "draft.md",
      source: CITEKEY_HOVER_SOURCE,
    });
  });
});

describe("attachCitationNavigation on a host with no Citation Popover", () => {
  it.each([
    ["popover", 0],
    ["page-preview", 1],
  ] as const)(
    "with the hover action %s, asks Page preview for %i notes",
    (action, previews) => {
      const { element, links, navigation } = citation(
        [work("doe2024", "Doe (2024)")],
        { surface: "reading" },
        { ...hoverPreferences(defaults), action },
      );
      attachCitationNavigation(element, {
        ...navigation,
        showPopover: Option.none(),
      });

      element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

      expect(links).toHaveLength(previews);
    },
  );
});

describe("hoverWikilinkCitation", () => {
  it.each([
    ["stops the hover before Obsidian with a Citation Popover", true, 0],
    ["leaves the hover to Obsidian with no Citation Popover", false, 1],
  ] as const)("%s", (_case, hasPopover, reached) => {
    const { element, navigation } = citation([work("doe2024", "Doe (2024)")]);
    const container = document.createElement("div");
    container.append(element);
    const native: Event[] = [];
    container.addEventListener("mouseover", (event) => native.push(event));
    element.addEventListener("mouseover", (event) => {
      hoverWikilinkCitation(event, element, {
        ...navigation,
        showPopover: hasPopover ? navigation.showPopover : Option.none(),
      });
    });

    element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

    expect(native).toHaveLength(reached);
  });
});

describe("attachClosedCitationGestures", () => {
  function attachClosed(
    works: readonly CitedWork[],
    where: GestureSurface = { surface: "reading" },
    hover: HoverPreferences = hoverPreferences(defaults),
  ) {
    const parts = citation(works, where, hover);
    attachClosedCitationGestures(parts.element, parts.navigation);
    return parts;
  }

  const click = (overrides: MouseEventInit = {}): MouseEvent =>
    new MouseEvent("click", { bubbles: true, cancelable: true, ...overrides });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens the work a Mod-click names, through the shared navigation flow", () => {
    vi.spyOn(Keymap, "isModifier").mockReturnValue(true);
    vi.spyOn(Keymap, "isModEvent").mockReturnValue("tab");
    const { element, requests, opened } = attachClosed([
      work("doe2024", "Doe (2024)"),
    ]);

    element.dispatchEvent(click({ ctrlKey: true }));

    expect(opened).toEqual([["doe2024", "tab"]]);
    expect(requests).toEqual([]);
  });
});

describe("clickWikilinkCitation", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function clicked(
    event: MouseEvent,
    where: GestureSurface = { surface: "reading" },
  ) {
    const parts = citation([work("doe2024", "Doe (2024)")], where);
    const native: MouseEvent[] = [];
    const edited: MouseEvent[] = [];
    const container = document.createElement("div");
    container.append(parts.element);
    container.addEventListener("click", (reached) =>
      native.push(reached as MouseEvent),
    );
    parts.element.addEventListener("click", (own) => {
      clickWikilinkCitation(own, {
        where,
        edit: (reached) => edited.push(reached),
      });
    });
    parts.element.dispatchEvent(event);
    return { ...parts, native, edited };
  }

  const click = (overrides: MouseEventInit = {}): MouseEvent =>
    new MouseEvent("click", { bubbles: true, cancelable: true, ...overrides });

  it("swallows a plain reading-mode click, and edits nothing", () => {
    const event = click();

    const { requests, native, edited } = clicked(event);

    expect(requests).toEqual([]);
    expect(edited).toEqual([]);
    expect(event.defaultPrevented).toBe(true);
    expect(native).toEqual([]);
  });

  it("leaves a Mod-click to Obsidian", () => {
    vi.spyOn(Keymap, "isModifier").mockReturnValue(true);
    const event = click({ ctrlKey: true });

    const { opened, native, edited } = clicked(event, {
      surface: "editor",
      editorMode: "live-preview",
    });

    expect(opened).toEqual([]);
    expect(edited).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
    expect(native).toHaveLength(1);
  });
});
