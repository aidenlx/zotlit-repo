import type { App } from "obsidian";
// @vitest-environment happy-dom
import { Component } from "obsidian";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, expect, it, vi } from "vitest";

import { isDraftMarkdown } from "@zotlit/obsidian-kit/reading-view.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { PreviewMarkdown } from "./markdown.tsx";
import type { PreviewRenderResult } from "./render.ts";

import { emptyRender } from "#core/render/index.ts";

const renderer = vi.hoisted(() => ({ render: vi.fn() }));
const app = stubService<App>("App", {
  vault: stubService<App["vault"]>("Vault", { getConfig: () => false }),
});
vi.mock("obsidian", async (original) => ({
  ...(await original<typeof import("obsidian")>()),
  MarkdownRenderer: renderer,
}));
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it.each([
  ["note", "notes/current.md"],
  ["annotation", "notes/previous.md"],
] as const)(
  "renders identical %s text with its own source path",
  async (surface, sourcePath) => {
    const markdown = "Identical note and highlight";
    const rendered = Promise.withResolvers<void>();
    renderer.render.mockImplementation(async (_app, text, target) => {
      target.textContent = text;
      rendered.resolve();
    });
    const container = document.createElement("div");
    document.body.append(container);
    using _mounted = {
      [Symbol.dispose]() {
        render(null, container);
        container.remove();
      },
    };
    const result: PreviewRenderResult = {
      ...emptyRender({ sourceRevision: "second", snapshotRevision: "paper" }),
      creationBody: markdown,
      annotation: markdown,
      sourcePath: "notes/current.md",
      annotationSourcePath: "notes/previous.md",
      citations: [],
      annotationCitations: [],
    };
    await act(async () => {
      render(
        h(PreviewMarkdown, {
          app,
          markdown,
          surface,
          result,
        }),
        container,
      );
    });
    await act(() => rendered.promise);
    expect(container.querySelector("[data-zotlit-preview-pending]")).toBeNull();
    expect(renderer.render).toHaveBeenCalledWith(
      expect.anything(),
      markdown,
      expect.anything(),
      sourcePath,
      expect.anything(),
    );
  },
);

it("keeps managed Markdown free of extra borders and unloads children when replaced or closed", async () => {
  const unloaded = vi.fn();
  const calls: string[] = [];
  let rendered = Promise.withResolvers<void>();
  class RenderChild extends Component {
    override onunload() {
      unloaded();
    }
  }
  renderer.render.mockImplementation(
    async (
      ...args: Parameters<typeof import("obsidian").MarkdownRenderer.render>
    ) => {
      const [, markdown, target, , owner] = args;
      calls.push(markdown);
      expect(isDraftMarkdown(target)).toBe(true);
      owner.addChild(new RenderChild());
      for (const line of markdown.split("\n")) {
        if (!line || line.startsWith("%%")) continue;
        const paragraph = document.createElement("p");
        paragraph.textContent = line;
        target.append(paragraph);
      }
      rendered.resolve();
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const source =
    "Outside\n%%zt-managed%%\nManaged text\n%%/zt-managed%%\nAfter";
  await act(async () => {
    render(
      h(PreviewMarkdown, {
        app,
        markdown: source,
        result: null,
      }),
      container,
    );
  });
  await act(() => rendered.promise);
  expect(container.textContent).toBe("OutsideManaged textAfter");
  expect(container.querySelector("[data-zotlit-preview-pending]")).toBeNull();
  expect(
    [...container.querySelectorAll("p")].map((element) => element.className),
  ).toEqual(["", "", ""]);
  expect(calls[0]).toBe(source);
  expect(container.textContent).toBe("OutsideManaged textAfter");
  expect(container.querySelector("p")?.className).toBe("");
  const firstChildren = calls.length;
  rendered = Promise.withResolvers<void>();
  await act(async () => {
    render(
      h(PreviewMarkdown, {
        app,
        markdown: "Replacement",
        result: null,
      }),
      container,
    );
  });
  await act(() => rendered.promise);
  expect(container.textContent).toBe("Replacement");
  expect(unloaded).toHaveBeenCalledTimes(firstChildren);
  await act(async () => {
    render(null, container);
  });
  expect(unloaded).toHaveBeenCalledTimes(calls.length);
});

it("shows a placeholder instead of a blank sheet when there is nothing to preview", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  await act(async () => {
    render(
      h(PreviewMarkdown, { app, markdown: " \n", result: null }),
      container,
    );
  });
  expect(container.textContent).toBe("No content to preview");
  expect(container.querySelector(".markdown-preview-view")).toBeNull();
  expect(renderer.render).not.toHaveBeenCalled();
  await act(async () => {
    render(
      h(PreviewMarkdown, {
        app,
        markdown: "",
        result: null,
        properties: [
          { key: "title", value: "A study", missing: false, position: 1 },
        ],
      }),
      container,
    );
  });
  expect(container.querySelector("[data-part=row]")?.textContent).toBe(
    "titleA study",
  );
  expect(
    container.querySelector(".markdown-preview-view")?.textContent,
  ).toContain("No content to preview");
  await act(async () => {
    render(
      h(PreviewMarkdown, {
        app,
        markdown: "",
        result: null,
        showMarkdown: true,
      }),
      container,
    );
  });
  expect(container.querySelector("pre")).toBeNull();
  expect(container.textContent).toBe("No content to preview");
});

it("shows the placeholder when the source renders to nothing, as an empty Managed Region does", async () => {
  const rendered = Promise.withResolvers<void>();
  renderer.render.mockImplementation(
    async (
      ...args: Parameters<typeof import("obsidian").MarkdownRenderer.render>
    ) => {
      const [, , target] = args;
      target.append(document.createElement("p"));
      rendered.resolve();
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  await act(async () => {
    render(
      h(PreviewMarkdown, {
        app,
        markdown: "%%zt-managed%%\n\n%%/zt-managed%%",
        result: null,
      }),
      container,
    );
  });
  await act(() => rendered.promise);
  expect(container.textContent).toContain("No content to preview");
  expect(
    container.querySelector<HTMLElement>("[data-zotlit-preview-pending]"),
  ).toBeNull();
  expect(
    container.querySelector("[data-zotlit-draft]")?.closest("[hidden]"),
  ).not.toBeNull();
});

it("prints the render's own frontmatter block above the body in the Markdown view", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  await act(async () => {
    render(
      h(PreviewMarkdown, {
        app,
        markdown: "# A study\n",
        result: null,
        frontmatterBlock: "title: A study\n",
        showMarkdown: true,
      }),
      container,
    );
  });
  expect(container.querySelector("pre")?.textContent).toBe(
    "---\ntitle: A study\n---\n# A study\n",
  );
});

it("opens the Properties block when the Properties tab asks, and leaves the toggle to the reader after that", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const sheet = (expandProperties: boolean) =>
    h(PreviewMarkdown, {
      app,
      markdown: "",
      result: null,
      properties: [
        { key: "title", value: "A study", missing: false, position: 1 },
      ],
      expandProperties,
    });
  const heading = () =>
    container.querySelector<HTMLElement>(".metadata-properties-heading")!;
  const collapsed = () =>
    container
      .querySelector(".metadata-container")
      ?.classList.contains("is-collapsed");
  await act(async () => render(sheet(false), container));
  await act(async () => heading().click());
  expect(collapsed()).toBe(true);
  await act(async () => render(sheet(true), container));
  expect(collapsed()).toBe(false);
  await act(async () => heading().click());
  expect(collapsed()).toBe(true);
});
