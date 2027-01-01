export interface GeneratedArtifact {
  readonly task: string;
  readonly paths: readonly string[];
}

export const GENERATED_ARTIFACTS: readonly (readonly GeneratedArtifact[])[] = [
  [
    {
      task: "@zotlit/zotero-types#generate:fields",
      paths: ["packages/zotero-types/src/fields.ts"],
    },
    {
      task: "@zotlit/zotero-types#generate:item-types",
      paths: ["packages/zotero-types/src/item-types.ts"],
    },
    {
      task: "@zotlit/zotero-types#generate:field-labels",
      paths: ["packages/zotero-types/src/field-labels.ts"],
    },
    {
      task: "@zotlit/zotero-types#generate:csl",
      paths: ["packages/zotero-types/src/csl.ts"],
    },
    {
      task: "@zotlit/zotero-types#generate:vocabulary",
      paths: ["packages/zotero-types/src/vocabulary.ts"],
    },
  ],
  [
    {
      task: "@zotlit/citations#record-oracle",
      paths: ["packages/citations/src/__fixtures__/oracle/pandoc-3.15.json.br"],
    },
    {
      task: "@zotlit/db#generate:contract",
      paths: ["packages/db/src/contract/generated"],
    },
    {
      task: "@zotlit/zotero-compat#generate:client-data",
      paths: [
        "packages/zotero-compat/src/isbn-ranges.ts",
        "packages/zotero-compat/src/date-formats.ts",
      ],
    },
    {
      task: "@zotlit/filter-expression#generate:parser",
      paths: ["packages/filter-expression/src/generated"],
    },
    {
      task: "@zotlit/item-query#generate:unicode",
      paths: ["packages/item-query/src/regexp-unicode.json"],
    },
    {
      task: "@zotlit/pandoc-pack#generate:locator-terms",
      paths: ["apps/pandoc-pack/src/worker/filter/locator-terms.ts"],
    },
    {
      task: "@zotlit/search-tokenizer#generate:chinese-variants",
      paths: ["packages/search-tokenizer/src/chinese-variants.json"],
    },
    {
      task: "@zotlit/template-workbench#generate:eta",
      paths: [
        "packages/template-workbench/src/core/language/eta-parser.ts",
        "packages/template-workbench/src/core/language/eta-parser.terms.ts",
      ],
    },
    {
      task: "@zotlit/zotero-reads#generate:machine-table",
      paths: ["packages/zotero-reads/src/worker/web-api-machine.table.md"],
    },
  ],
  [
    {
      task: "@zotlit/item-query#generate:schema",
      paths: ["packages/item-query/generated"],
    },
    {
      task: "@zotlit/scripts#generate:sample-items",
      paths: ["packages/notes/src/core/template-preview/samples/generated"],
    },
  ],
];

export interface GeneratedRun {
  readonly regenerate: (tasks: readonly string[]) => Promise<unknown>;
  readonly status: (paths: readonly string[]) => Promise<string>;
}

export async function checkGenerated({
  regenerate,
  status,
}: GeneratedRun): Promise<void> {
  for (const stage of GENERATED_ARTIFACTS)
    await regenerate(stage.map((artifact) => artifact.task));
  const stale = (
    await status(
      GENERATED_ARTIFACTS.flat().flatMap((artifact) => artifact.paths),
    )
  ).trim();
  if (stale) {
    throw new Error(
      `Regenerated output differs from the commit. A generator owns these files: change its source, then commit the output that this check wrote.\n${stale}`,
    );
  }
}

export const UNGATED_GENERATORS: Readonly<Record<string, string>> = {
  "@zotlit/plugin-messages#generate:language-packs":
    "writes generated/, which git ignores; the lint and test tasks build it",
  "@zotlit/reader-messages#generate:language-packs":
    "writes generated/, which git ignores; the lint and test tasks build it",
};
