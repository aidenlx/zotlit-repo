import { TFile } from "obsidian";
import { describe, expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import {
  isDefaultProfileDocument,
  templateDocumentKind,
  templatePartialName,
  templateWorkbenchTitle,
} from "./document-kind.ts";

const file = (path: string) => Object.assign(new TFile(), { path });

describe("templateDocumentKind", () => {
  it("names the Citation Template and a Shared Partial inside the folder", () => {
    expect(
      templateDocumentKind(file("templates/zotlit-citation.md"), "templates"),
    ).toBe("citation");
    expect(
      templateDocumentKind(
        file("templates/zotlit-partial.authors.md"),
        "templates",
      ),
    ).toBe("partial");
  });

  it("opens the same filename outside the folder with the Profile tabs", () => {
    expect(
      templateDocumentKind(
        file("Notes/zotlit-partial.authors.md"),
        "templates",
      ),
    ).toBe("profile");
    expect(
      templateDocumentKind(
        file("templates/nested/zotlit-citation.md"),
        "templates",
      ),
    ).toBe("profile");
    expect(
      templatePartialName("Notes/zotlit-partial.authors.md", "templates"),
    ).toBeNull();
  });

  it("reads a vault-root template folder", () => {
    expect(templateDocumentKind(file("zotlit-citation.md"), "")).toBe(
      "citation",
    );
    expect(templatePartialName("zotlit-partial.authors.md", "")).toBe(
      "authors",
    );
    expect(templateDocumentKind(file("templates/zotlit-citation.md"), "")).toBe(
      "profile",
    );
  });

  it("opens the fileless Default Profile draft with the Profile tabs", () => {
    expect(templateDocumentKind(null, "templates")).toBe("profile");
  });
});

describe("templateWorkbenchTitle", () => {
  it.each([
    {
      kind: "citation",
      profile: null,
      partial: null,
      title: m.template_workbench_title_citation(),
    },
    {
      kind: "partial",
      profile: null,
      partial: "authors",
      title: m.template_workbench_title_partial({ name: "authors" }),
    },
    {
      kind: "profile",
      profile: "Paper",
      partial: null,
      title: m.template_workbench_title_profile({ label: "Paper" }),
    },
    {
      kind: "profile",
      profile: null,
      partial: null,
      title: m.template_workbench_name(),
    },
  ] as const)("names a $kind document", ({ kind, profile, partial, title }) => {
    expect(templateWorkbenchTitle(kind, profile, partial)).toBe(title);
  });
});

describe("isDefaultProfileDocument", () => {
  it("recognizes the built-in draft and the configured Default file without reading its source", () => {
    expect(
      isDefaultProfileDocument({
        draft: true,
        filePath: null,
        defaultPath: "templates/zotlit-profile.default.md",
      }),
    ).toBe(true);
    expect(
      isDefaultProfileDocument({
        draft: false,
        filePath: "templates/zotlit-profile.default.md",
        defaultPath: "templates/zotlit-profile.default.md",
      }),
    ).toBe(true);
    expect(
      isDefaultProfileDocument({
        draft: false,
        filePath: "templates/paper.md",
        defaultPath: "templates/zotlit-profile.default.md",
      }),
    ).toBe(false);
  });
});
