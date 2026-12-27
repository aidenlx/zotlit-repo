import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect, vi } from "vitest";

import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { createObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";

import { referencedExcerpts } from "./references.ts";

const PATH = "Notes/Paper.md";

function vaultWith(content: string) {
  const host = createObsidianHost({ [PATH]: content });
  const resolve = vi.fn((path: string, _source: string) => ({ path }));
  Object.assign(host.metadataCache, {
    getFileCache: () => {
      throw new Error("The cached note content is stale");
    },
    getFirstLinkpathDest: resolve,
  });
  return { host, resolve };
}

const referenced = (host: ReturnType<typeof vaultWith>["host"]) =>
  referencedExcerpts(host.file(PATH)).pipe(
    Effect.provide(
      layerHost({
        vault: host.vault,
        metadataCache: host.metadataCache,
        workspace: host.workspace,
      }),
    ),
  );

const scan = (content: string) =>
  Effect.gen(function* () {
    const { host, resolve } = vaultWith(content);
    return { ...(yield* referenced(host)), resolve };
  });

it.effect("reads the links of an open note's unsaved text", () =>
  Effect.gen(function* () {
    const { host } = vaultWith("![[Images/saved.png]]");
    host.openInEditor(host.file(PATH)).edit("![[Images/typed.png]]");

    const referencedResult = yield* referenced(host);
    expect(referencedResult.paths).toEqual(["Images/typed.png"]);
  }),
);

it.effect.each([
  "![[Images/current.png|200]]",
  "[[Images/current.png|Figure]]",
  "![Figure](Images/current.png)",
  "[Figure](Images/current.png)",
  "![Figure][current]\n\n[current]: Images/current.png",
  "[current][]\n\n[current]: Images/current.png",
  "[Current]\n\n[current]: Images/current.png",
])("resolves the current target from %s with no cached references", (content) =>
  Effect.gen(function* () {
    const result = yield* scan(content);
    expect(result.paths).toEqual(["Images/current.png"]);
    expect(result.resolve).toHaveBeenCalledExactlyOnceWith(
      "Images/current.png",
      "Notes/Paper.md",
    );
  }),
);

it.effect(
  "excludes inline code, fenced code, escaped links and unused reference definitions",
  () =>
    Effect.gen(function* () {
      const { paths } = yield* scan(
        [
          "`![[inline.png]]` and `[ordinary](inline-link.png)`",
          "```md\n![[fenced.png]]\n![image](fenced-markdown.png)\n```",
          "\\[[escaped.png]]",
          "[unused]: unused.png",
          "",
          "[Kept](current.png)",
        ].join("\n\n"),
      );
      expect(paths).toEqual(["current.png"]);
    }),
);

it.effect(
  "decodes Markdown destinations and strips subpaths before Obsidian resolution",
  () =>
    Effect.gen(function* () {
      const { paths } = yield* scan(
        "[One](Images/space%20name.png)\n[Two](<Images/angle name.png>)\n[Three](Images/round\\(name\\).png)\n[[Images/wiki.png#heading|Figure]]\n[Hash](Images/hash%23name.png#section)",
      );
      expect(paths).toEqual([
        "Images/space name.png",
        "Images/angle name.png",
        "Images/round(name).png",
        "Images/wiki.png",
        "Images/hash#name.png",
      ]);
    }),
);

const excerpt = (digit: string) =>
  `zotlit-excerpt-${digit.repeat(64)}-${"0".repeat(64)}.png`;
const link = (annotation: string) =>
  `[1](zotero://open/library/items/RGRPDF24?annotation=${annotation}&page=1)`;

it.effect("ties an excerpt image to the annotation that its block links", () =>
  Effect.gen(function* () {
    const { imagePathByAnnotationKey } = yield* scan(
      [
        `> [!note] Page ${link("FDRFQ7C2")}\n>\n> ![[${excerpt("a")}]]`,
        `- ${link("TYY6Z6ZF")} ![[${excerpt("b")}]]\n- [1](zotero://open/groups/77/items/RGRPDF24?annotation=4PE492KU) ![](${excerpt("c")})`,
      ].join("\n\n"),
    );
    expect([...imagePathByAnnotationKey]).toEqual([
      ["FDRFQ7C2", excerpt("a")],
      ["TYY6Z6ZF", excerpt("b")],
      ["4PE492KUg77", excerpt("c")],
    ]);
  }),
);

it.effect(
  "leaves an excerpt image without a link apart from the annotation of another block",
  () =>
    Effect.gen(function* () {
      const { imagePathByAnnotationKey } = yield* scan(
        `- Excerpt image unavailable. ${link("FDRFQ7C2")}\n- ![[${excerpt("b")}]]`,
      );
      expect([...imagePathByAnnotationKey]).toEqual([]);
    }),
);
