import type { App } from "obsidian";
// @vitest-environment happy-dom
import { Component } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isDraftMarkdown } from "@zotlit/obsidian-kit/reading-view.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { presentCitations, renderPreviewMarkdown } from "./markdown.tsx";

import {
  createRenderFixture,
  PROFILE_SOURCE,
  renderPreviewProfile,
  SAVED_NOTE,
} from "#__fixtures__/view/preview/render.ts";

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

describe("citations placed in a draft", () => {
  it("places citations after an inline footnote in the draft body", async () => {
    await using fixture = await createRenderFixture({});
    const markdown =
      "First [@figures2014]. Foot^[note [@figures2014, p. 3]] then [@figures2014].";
    const result = await renderPreviewProfile(fixture.deps, {
      source: PROFILE_SOURCE.replace("Personal space.", markdown),
      snapshot: fixture.snapshot,
    });
    const el = document.createElement("div");
    el.innerHTML =
      '<p>First [@figures2014]. Foot<sup class="footnote-ref">1</sup> then [@figures2014].</p><section class="footnotes"><ol><li>note [@figures2014, p. 3]</li></ol></section>';
    await presentCitations(el, result.citations, {
      markdown: result.creationBody!,
      parseElements: result.parseElements,
    });
    expect(el.querySelector("p")!.children).toHaveLength(3);
    expect(el.querySelector("li")!.children).toHaveLength(1);
  });

  it("leaves the escaped key in a draft and places both real citations", async () => {
    await using fixture = await createRenderFixture({});
    const markdown = "\\@figures2014 then @figures2014 and @figures2014";
    const result = await renderPreviewProfile(fixture.deps, {
      source: PROFILE_SOURCE.replace("Personal space.", markdown),
      snapshot: fixture.snapshot,
    });
    const element = document.createElement("div");
    element.textContent = markdown.slice(1);
    await presentCitations(element, result.citations, {
      markdown: result.creationBody!,
      parseElements: result.parseElements,
    });
    expect(
      Array.from(element.children, (node) => node.previousSibling?.nodeValue),
    ).toEqual(["@figures2014 then ", " and "]);
  });

  it.each(["", "#cite:locator=3"])(
    "formats native Literature Note links with '%s' through the same draft presentation and retains their target",
    async (fragment) => {
      await using fixture = await createRenderFixture({
        existing: SAVED_NOTE,
        wikilinks: true,
      });
      const target = `notes/paper.md${fragment}`;
      const result = await renderPreviewProfile(fixture.deps, {
        source: PROFILE_SOURCE.replace("Personal space.", `[[${target}]]`),
        snapshot: fixture.snapshot,
      });
      expect(result.diagnostics).toEqual([]);
      const element = document.createElement("div");
      element.innerHTML = `<a class="internal-link" data-href="${target}" href="${target}">${target}</a>`;
      await presentCitations(element, result.citations, {
        markdown: `[[${target}]]`,
        parseElements: result.parseElements,
      });
      expect(result.citations[0]?.text.content).toEqual([
        { t: "Str", c: "[1]" },
      ]);
      expect(element.querySelector("a")?.getAttribute("href")).toBe(target);
      expect(result.citations[0]?.links[0]?.citation.item.citekey).toBe(
        "figures2014",
      );
    },
  );
});
