import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { OxlintConfig } from "oxlint";

const oxlint = join(
  dirname(createRequire(import.meta.url).resolve("oxlint/package.json")),
  "bin/oxlint",
);

/** The rules that report in each file, with their options. Oxlint itself applies the overrides, to empty files at the same paths, and a probe stands in for each rule. */
export function resolvedRules(
  packages: ReadonlyMap<string, OxlintConfig>,
  files: readonly string[],
): Map<string, Map<string, readonly unknown[]>> {
  const names = new Set<string>();
  const given: unknown[][] = [];
  const probed = (rules: object = {}) =>
    Object.fromEntries(
      Object.entries(rules).map(([rule, entry]: [string, unknown]) => {
        const name = rule.replace(/^eslint\//, "").replaceAll("/", "--");
        names.add(name);
        const [severity, ...options] = [entry].flat();
        if (options.length === 0) return [`probe/${name}`, severity];
        return [`probe/${name}`, [severity, given.push(options) - 1]];
      }),
    );
  const layer = (config: OxlintConfig): object => ({
    extends: config.extends?.map(layer),
    rules: probed(config.rules),
    overrides: config.overrides?.map(({ files, excludeFiles, rules }) => ({
      files,
      excludeFiles,
      rules: probed(rules),
    })),
  });
  const root = realpathSync(mkdtempSync(join(tmpdir(), "resolved-rules-")));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  try {
    for (const [directory, config] of packages)
      write(
        join(directory, "oxlint.config.ts"),
        `export default ${JSON.stringify({
          ...layer(config),
          plugins: [],
          categories: { correctness: "off" },
          jsPlugins: [join(root, "probe.js")],
        })};`,
      );
    write(
      "probe.js",
      `const rule = (name) => ({
  meta: { schema: false },
  create: (context) => ({
    Program(node) {
      context.report({ node, message: JSON.stringify([name, context.options[0] ?? null]) });
    },
  }),
});
export default {
  meta: { name: "probe" },
  rules: Object.fromEntries(${JSON.stringify([...names])}.map((name) => [name, rule(name)])),
};`,
    );
    for (const file of files) write(file, "export {};\n");
    const run = spawnSync(
      process.execPath,
      [oxlint, "--format=json", ...packages.keys()],
      { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 },
    );
    if (run.error) throw run.error;
    if (!run.stdout.startsWith("{")) throw new Error(run.stdout + run.stderr);
    const { diagnostics } = JSON.parse(run.stdout) as {
      diagnostics: { message: string; filename: string }[];
    };
    const found = new Map<string, Map<string, readonly unknown[]>>();
    for (const { message, filename } of diagnostics) {
      const [name, index] = JSON.parse(message) as [string, number | null];
      const file = relative(root, join(root, filename)).replaceAll("\\", "/");
      const rules = found.get(file) ?? new Map<string, readonly unknown[]>();
      found.set(file, rules);
      rules.set(
        name.replaceAll("--", "/"),
        index === null ? [] : given[index]!,
      );
    }
    return found;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
