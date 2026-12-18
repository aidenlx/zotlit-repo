/** The files of the repository that oxlint and zotlit-check skip, from the repository root. */
export const REPO_IGNORE_PATTERNS = [
  // Build output, caches and installed packages are not source.
  "**/dist/**",
  "**/dist-dev/**",
  "**/dist-mobile/**",
  "**/build/**",
  "**/.turbo/**",
  "**/.next/**",
  "**/node_modules/**",
  "**/coverage/**",
  "**/*.min.js",
  "pnpm-lock.yaml",
  // Agent skills and settings; most skills are upstream copies (skills-lock.json).
  ".agents/**",
  ".claude/**",
  // Probes and drafts, which git ignores.
  ".scratch/**",
  // Generated Fixture Vaults and the prebuilt plugin that they install.
  "tests/fixture-vault-*/**",
  "packages/scripts/lib/fixture/vault-plugins/**",
  // Lint test input that breaks the Effect rules on purpose.
  "packages/config/__fixtures__/effect-lint/**",
  // Upstream pdf.js types and the build of the pdf.js fork (provenance.json).
  "packages/pdfjs-dist/**",
  "packages/pdfjs/dist/**",
];

/** The files that a package's oxlint config skips, from the package folder. */
export const PACKAGE_IGNORE_PATTERNS = {
  // The ZotLit Cloud contract, copied as written (provenance.json).
  "packages/cloud-contract": ["zotlit-cloud/**"],
  // lezer-generator writes this code.
  "packages/filter-expression": ["src/generated/**"],
  // Generated from messages/*.json.
  "packages/plugin-messages": ["generated/**"],
  "packages/reader-messages": ["generated/**"],
  // Upstream Zotero files, copied as written (provenance.json).
  "packages/zotero-compat": ["zotero-client/**"],
} as const satisfies Record<string, readonly string[]>;

export const IGNORE_PATTERNS_FROM_ROOT: readonly string[] = [
  ...REPO_IGNORE_PATTERNS,
  ...Object.entries(PACKAGE_IGNORE_PATTERNS).flatMap(([folder, globs]) =>
    globs.map((glob) => `${folder}/${glob}`),
  ),
];
