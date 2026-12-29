import type {
  EmbedComponent,
  EmbedContext,
  EmbedCreator,
} from "#/obsidian/private.ts";
import type { TFile } from "obsidian";
import { expect, it } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { registryApp } from "#/obsidian/__fixtures__/registry-app.ts";
import { makeTakeover } from "#/obsidian/takeover.ts";

function embedBy(by: string): EmbedCreator {
  return () =>
    Object.assign({} satisfies Partial<EmbedComponent> as EmbedComponent, {
      by,
    });
}

function registries() {
  const typeByExtension: Record<string, string> = { pdf: "pdf" };
  const native = embedBy("obsidian");
  const embedByExtension: Record<string, EmbedCreator> = { pdf: native };
  const app = registryApp({
    viewRegistry: {
      typeByExtension,
      registerExtensions: (extensions: string[], viewType: string) => {
        for (const extension of extensions)
          typeByExtension[extension] = viewType;
      },
      unregisterExtensions: (extensions: string[]) => {
        for (const extension of extensions) delete typeByExtension[extension];
      },
    },
    embedRegistry: {
      embedByExtension,
      registerExtension: (extension: string, creator: EmbedCreator) => {
        embedByExtension[extension] = creator;
      },
      unregisterExtension: (extension: string) => {
        delete embedByExtension[extension];
      },
    },
  });
  const shown = (path: string) =>
    (
      embedByExtension.pdf?.(
        {} as EmbedContext,
        stubService<TFile>("TFile", { path }),
        "",
      ) as (EmbedComponent & { by: string }) | null | undefined
    )?.by ?? null;
  return { app, typeByExtension, embedByExtension, native, shown };
}

const reader = embedBy("reader");

it("shows the embeds that a route chooses in the reader while the takeover is off, and gives the rest to Obsidian", () => {
  const host = registries();
  using takeover = makeTakeover(host.app, {
    viewType: "zotlit-pdf",
    creator: reader,
    report: () => {},
  });

  const stop = takeover.routeEmbeds((file) => file.path === "zotero.pdf");
  expect([host.shown("zotero.pdf"), host.shown("other.pdf")]).toEqual([
    "reader",
    "obsidian",
  ]);
  expect(host.typeByExtension.pdf).toBe("pdf");

  takeover.set(true);
  expect([host.shown("zotero.pdf"), host.shown("other.pdf")]).toEqual([
    "reader",
    "reader",
  ]);
  expect(host.typeByExtension.pdf).toBe("zotlit-pdf");

  takeover.set(false);
  expect([host.shown("zotero.pdf"), host.shown("other.pdf")]).toEqual([
    "reader",
    "obsidian",
  ]);

  stop();
  expect(host.embedByExtension.pdf).toBe(host.native);
  expect(host.typeByExtension.pdf).toBe("pdf");
});

it("keeps every embed in the reader while the takeover is on and a route stops", () => {
  const host = registries();
  using takeover = makeTakeover(host.app, {
    viewType: "zotlit-pdf",
    creator: reader,
    report: () => {},
  });
  takeover.set(true);
  const stop = takeover.routeEmbeds(() => false);
  stop();

  expect(host.shown("other.pdf")).toBe("reader");
  takeover.set(false);
  expect(host.embedByExtension.pdf).toBe(host.native);
});

it("gives Obsidian's own embed back when the takeover goes", () => {
  const host = registries();
  const takeover = makeTakeover(host.app, {
    viewType: "zotlit-pdf",
    creator: reader,
    report: () => {},
  });
  takeover.routeEmbeds(() => true);
  takeover[Symbol.dispose]();

  expect(host.embedByExtension.pdf).toBe(host.native);
  expect(host.typeByExtension.pdf).toBe("pdf");
});
