import type { App } from "obsidian";
// @vitest-environment happy-dom
import { Component } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import { isDraftMarkdown } from "@zotlit/obsidian-kit/reading-view.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { renderPreviewMarkdown } from "./markdown.tsx";

const renderer = vi.hoisted(() => ({
  render: vi.fn<typeof import("obsidian").MarkdownRenderer.render>(),
}));
const app = stubService<App>("App", {
  vault: stubService<App["vault"]>("Vault", {
    getConfig: ((key: string) =>
      key === "attachmentFolderPath"
        ? "/"
        : false) as App["vault"]["getConfig"],
  }),
});
vi.mock("obsidian", async (original) => ({
  ...(await original<typeof import("obsidian")>()),
  MarkdownRenderer: renderer,
}));
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("passes managed Markdown whole and unloads each renderer's children when replaced or closed", async () => {
  const unloaded = vi.fn();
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
      expect(isDraftMarkdown(target)).toBe(true);
      owner.addChild(new RenderChild());
      target.appendChild(document.createElement("p")).textContent = markdown;
    },
  );
  const el = document.createElement("div");
  for (const [index, markdown] of [
    "Outside\n%%zt-managed%%\nManaged text\n%%/zt-managed%%\nAfter",
    "Replacement",
  ].entries()) {
    const rendered = Promise.withResolvers<boolean>();
    const close = renderPreviewMarkdown(
      el,
      { app, markdown, sourcePath: "notes/current.md", citations: [] },
      rendered.resolve,
    );
    await expect(rendered.promise).resolves.toBe(false);
    expect(renderer.render).toHaveBeenLastCalledWith(
      app,
      markdown,
      expect.any(HTMLElement),
      "notes/current.md",
      expect.any(Component),
    );
    expect(el.querySelector("p")).not.toBeNull();
    expect(el.dataset["zotlitPreviewPending"]).toBeUndefined();
    close();
    expect(unloaded).toHaveBeenCalledTimes(index + 1);
    expect(el.hasChildNodes()).toBe(false);
  }
});

it("reports empty output when the renderer emits only an empty paragraph", async () => {
  renderer.render.mockImplementation(async (_app, _text, target) => {
    target.append(document.createElement("p"));
  });
  const el = document.createElement("div");
  const rendered = Promise.withResolvers<boolean>();
  const close = renderPreviewMarkdown(
    el,
    {
      app,
      markdown: "%%zt-managed%%\n\n%%/zt-managed%%",
      sourcePath: "",
      citations: [],
    },
    rendered.resolve,
  );
  try {
    await expect(rendered.promise).resolves.toBe(true);
    expect(el.dataset["zotlitPreviewPending"]).toBeUndefined();
  } finally {
    close();
  }
});
