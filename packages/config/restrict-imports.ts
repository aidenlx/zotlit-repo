import type { OxlintConfig } from "oxlint";

export type ImportPath = {
  name: string;
  importNames?: string[];
  allowImportNames?: string[];
  allowTypeImports?: boolean;
  message?: string;
};
export type ImportPattern = {
  group?: string[];
  regex?: string;
  importNames?: string[];
  allowImportNames?: string[];
  allowTypeImports?: boolean;
  message?: string;
};
export type ImportRestriction = ImportPath | ImportPattern;

export type RestrictedImports = {
  patterns: ImportPattern[];
  paths: ImportPath[];
};

const allowances = new WeakMap<object, ReadonlySet<ImportRestriction>>();

/** Builds the options of a no-restricted-imports entry. Oxlint replaces the entry of the config or override before it, so each entry starts from that list, adds to it, and names in `allow` each restriction that it lifts. */
export function restrictImports(
  from: RestrictedImports,
  {
    add = [],
    allow = [],
  }: {
    add?: readonly ImportRestriction[];
    allow?: readonly ImportRestriction[];
  },
): RestrictedImports {
  const kept = [...from.patterns, ...from.paths].filter(
    (restriction) => !allow.includes(restriction),
  );
  const restrictions = [...kept, ...add];
  const imports: RestrictedImports = {
    patterns: restrictions.filter((restriction) => !("name" in restriction)),
    paths: restrictions.filter((restriction) => "name" in restriction),
  };
  allowances.set(imports, new Set([...(allowances.get(from) ?? []), ...allow]));
  return imports;
}

const nameOf = (restriction: ImportRestriction): string =>
  "name" in restriction
    ? [restriction.name, ...(restriction.importNames ?? [])].join(" ")
    : (restriction.group?.[0] ?? restriction.regex ?? "");

/** The config after the configs that it extends, in the order Oxlint applies them. */
export const layersOf = (config: OxlintConfig): OxlintConfig[] => [
  ...(config.extends ?? []).flatMap(layersOf),
  config,
];

const entriesOf = (rules: object | undefined): unknown[] =>
  Object.entries(rules ?? {})
    .filter(([rule]) => rule.split("/").at(-1) === "no-restricted-imports")
    .map(([, entry]: [string, unknown]) => entry);

/** Reports each no-restricted-imports entry of a config that restrictImports did not build, or that drops a restriction of `base` or of an earlier entry without its name in `allow`. */
export function importRestrictionErrors(
  config: OxlintConfig,
  base: RestrictedImports,
): string[] {
  const layers = layersOf(config);
  const errors: string[] = [];
  if (!layers.some(({ rules }) => entriesOf(rules).length > 0))
    errors.push(
      "rules: no no-restricted-imports entry. Extend the config of @zotlit/config/oxlint.",
    );
  const earlier = new Set<ImportRestriction>([...base.patterns, ...base.paths]);
  const entries = layers.flatMap(({ rules, overrides = [] }) => [
    ...entriesOf(rules).map((entry) => ({ where: "rules", entry })),
    ...overrides.flatMap((override) =>
      entriesOf(override.rules).map((entry) => ({
        where: `override of ${override.files.join(", ")}`,
        entry,
      })),
    ),
  ]);
  for (const { where, entry } of entries) {
    const [severity, imports] = (Array.isArray(entry) ? entry : [entry]) as [
      unknown,
      RestrictedImports?,
    ];
    const allowed = imports && allowances.get(imports);
    if (severity !== "error" || !allowed) {
      errors.push(
        `${where}: this no-restricted-imports entry replaces the list before it. Write ["error", restrictImports(<that list>, { add, allow })] with restrictImports of @zotlit/config/restrict-imports.`,
      );
      continue;
    }
    const kept = new Set<ImportRestriction>([
      ...imports.patterns,
      ...imports.paths,
    ]);
    const dropped = [...earlier].filter(
      (restriction) => !kept.has(restriction) && !allowed.has(restriction),
    );
    if (dropped.length > 0)
      errors.push(
        `${where}: this no-restricted-imports entry drops ${dropped.map(nameOf).join("; ")}. Start restrictImports from the list that has them, or name each one in allow.`,
      );
    for (const restriction of kept) earlier.add(restriction);
  }
  return errors;
}
