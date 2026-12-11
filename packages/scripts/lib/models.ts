export interface ManifestRow {
  readonly config: string;
  readonly model: string;
  readonly view: string;
  readonly role: string;
  readonly expected: "holds" | readonly string[];
}

export interface Verdict {
  readonly broken: readonly string[];
  readonly unchecked: readonly string[];
  readonly held: boolean;
}

const CONTROL_ROLES = new Set(["neg control", "observation"]);

/** The type invariant of a model: it checks the model, not a promise, so no row must break it. */
export const TYPE_RULE = "TypeOK";

const cellsOf = (line: string) =>
  line
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((cell) => cell.trim());

export function parseManifest(text: string): ManifestRow[] {
  const rows: ManifestRow[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) continue;
    const [config, model, view, role, expected] = cellsOf(line);
    if (
      config === undefined ||
      model === undefined ||
      view === undefined ||
      role === undefined ||
      expected === undefined ||
      config === "Config" ||
      /^-+$/.test(config)
    )
      continue;
    rows.push({
      config,
      model,
      view,
      role,
      expected:
        expected === "holds"
          ? "holds"
          : expected
              .replace(/^breaks\s+/, "")
              .split(/,\s*/)
              .filter(Boolean),
    });
  }
  return rows;
}

export function readVerdict(report: string): Verdict {
  const broken = [...report.matchAll(/(?<=^## )\S+(?= breaks$)/gm)].map(
    (match) => match[0],
  );
  const unchecked = (/(?<=^## Rules not checked\n).*$/m.exec(report)?.[0] ?? "")
    .split(/,\s*/)
    .filter(Boolean);
  return { broken, unchecked, held: /^## Rules that hold$/m.test(report) };
}

export function describeVerdict(verdict: Verdict): string {
  return verdict.broken.length === 0
    ? "holds"
    : `breaks ${verdict.broken.join(", ")}`;
}

export function judge(row: ManifestRow, verdict: Verdict): string | undefined {
  const want = row.expected === "holds" ? [] : row.expected;
  const same =
    want.length === verdict.broken.length &&
    want.every((rule) => verdict.broken.includes(rule));
  if (!same)
    return `${row.config}: the manifest expects ${row.expected === "holds" ? "holds" : `breaks ${want.join(", ")}`}, the run ${describeVerdict(verdict)}`;
  if (row.expected === "holds" && verdict.unchecked.length > 0)
    return `${row.config}: holds, but these rules were not checked: ${verdict.unchecked.join(", ")}`;
  if (row.expected === "holds" && !verdict.held)
    return `${row.config}: the report names no rule that holds`;
  return undefined;
}

const CFG_KEYWORDS = new Set([
  "CONSTANT",
  "CONSTANTS",
  "INIT",
  "NEXT",
  "SPECIFICATION",
  "INVARIANT",
  "INVARIANTS",
  "PROPERTY",
  "PROPERTIES",
  "CONSTRAINT",
  "CONSTRAINTS",
  "ACTION_CONSTRAINT",
  "ACTION_CONSTRAINTS",
  "SYMMETRY",
  "VIEW",
  "ALIAS",
  "POSTCONDITION",
  "CHECK_DEADLOCK",
]);
const RULE_KEYWORDS = new Set([
  "INVARIANT",
  "INVARIANTS",
  "PROPERTY",
  "PROPERTIES",
]);

export function configRules(cfg: string): string[] {
  const rules: string[] = [];
  let inList = false;
  for (const word of cfg.split(/\s+/).filter(Boolean)) {
    if (CFG_KEYWORDS.has(word)) inList = RULE_KEYWORDS.has(word);
    else if (inList) rules.push(word);
  }
  return rules;
}

const identifiers = (text: string) => text.match(/[A-Za-z_]\w*/g) ?? [];

/** The top-level definitions of a module, and its VARIABLES, each name with its text, comments removed. */
function definitions(model: string): Map<string, string> {
  const defs = new Map<string, string>();
  let name: string | undefined;
  const text = model
    .replaceAll(/\(\*[\s\S]*?\*\)/g, "")
    .replaceAll(/\\\*.*$/gm, "")
    .replaceAll(/"[^"]*"/g, "");
  for (const line of text.split("\n")) {
    const head = /^VARIABLES?\b|^[A-Za-z_]\w*\s*(?:\([^)]*\))?\s*==/.exec(line);
    if (head !== null) {
      name = identifiers(head[0])[0] ?? "";
      defs.set(name, line.slice(head[0].length));
    } else if (/^\S/.test(line)) name = undefined;
    else if (name !== undefined) defs.set(name, `${defs.get(name)}\n${line}`);
  }
  return defs;
}

/** The variables that a definition reads, through each operator that it calls, at any depth. It sees only the operators that `definitions` reads (scope.md of verify-sync-schedule-models). */
const variablesRead =
  (defs: ReadonlyMap<string, string>, variables: ReadonlySet<string>) =>
  (name: string): Set<string> => {
    const read = new Set<string>();
    const seen = new Set([name]);
    const todo = [name];
    for (let next = todo.pop(); next !== undefined; next = todo.pop())
      for (const id of identifiers(defs.get(next) ?? ""))
        if (variables.has(id)) read.add(id);
        else if (defs.has(id) && !seen.has(id)) {
          seen.add(id);
          todo.push(id);
        }
    return read;
  };

/**
 * A VIEW merges states that differ only in the variables that it leaves out, so a config may
 * check with it only the rules that its model lists as `<View>Rules == {"Rule", ...}`, and each
 * listed rule must read none of those variables.
 */
export function viewProblems(
  config: string,
  cfg: string,
  model: string,
): string[] {
  const words = cfg.split(/\s+/).filter(Boolean);
  const at = words.indexOf("VIEW");
  if (at === -1) return [];
  const view = words[at + 1] ?? "";
  const lines = model.split("\n");
  const first = lines.findIndex((line) => line.startsWith(`${view}Rules ==`));
  if (first === -1)
    return [
      `${config}: the model has no ${view}Rules, the rules that VIEW ${view} keeps sound`,
    ];
  const definition = lines.slice(first).join("\n");
  const allowed = new Set(
    definition
      .slice(definition.indexOf("{") + 1, definition.indexOf("}"))
      .split(",")
      .map((rule) => rule.trim().replaceAll('"', ""))
      .filter(Boolean),
  );
  const defs = definitions(model);
  const variables = new Set(
    identifiers(defs.get("VARIABLES") ?? defs.get("VARIABLE") ?? ""),
  );
  const reads = variablesRead(defs, variables);
  const kept = reads(view);
  const unsound = [...allowed].flatMap((rule) => {
    const dropped = [...reads(rule)].filter((v) => !kept.has(v));
    return dropped.length === 0
      ? []
      : [
          `${config}: ${view}Rules lists ${rule}, which reads ${dropped.join(", ")}; VIEW ${view} leaves them out`,
        ];
  });
  return [
    ...unsound,
    ...configRules(cfg)
      .filter((rule) => !allowed.has(rule))
      .map(
        (rule) =>
          `${config}: checks ${rule} with VIEW ${view}, which leaves out variables of the model; ${view}Rules does not list ${rule}`,
      ),
  ];
}

export function uncontrolledRules(
  rows: readonly ManifestRow[],
  rulesByConfig: ReadonlyMap<string, readonly string[]>,
): Map<string, string[]> {
  const missing = new Map<string, string[]>();
  for (const model of new Set(rows.map((row) => row.model))) {
    const ofModel = rows.filter((row) => row.model === model);
    const rules = new Set(
      ofModel
        .flatMap((row) => rulesByConfig.get(row.config) ?? [])
        .filter((rule) => rule !== TYPE_RULE),
    );
    const controlled = new Set(
      ofModel
        .filter(
          (row) => CONTROL_ROLES.has(row.role) && row.expected !== "holds",
        )
        .flatMap((row) => (row.expected === "holds" ? [] : row.expected)),
    );
    const without = [...rules].filter((rule) => !controlled.has(rule));
    if (without.length > 0) missing.set(model, without);
  }
  return missing;
}

export function controlsOf(
  rows: readonly ManifestRow[],
  model: string,
  rule: string,
): string[] {
  return rows
    .filter(
      (row) =>
        row.model === model &&
        CONTROL_ROLES.has(row.role) &&
        row.expected !== "holds" &&
        row.expected.includes(rule),
    )
    .map((row) => row.config);
}

export function selectionProblems(
  names: readonly string[],
  manifests: readonly {
    readonly path: string;
    readonly rows: readonly ManifestRow[];
  }[],
): string[] {
  const problems = manifests
    .filter(({ rows }) => rows.length === 0)
    .map(({ path }) => `${path} has no config rows`);
  const models = [
    ...new Set(manifests.flatMap(({ rows }) => rows.map((row) => row.model))),
  ];
  for (const name of names)
    if (!models.includes(name))
      problems.push(
        `${name} is not a model. The models are: ${models.length === 0 ? "none" : models.join(", ")}`,
      );
  if (manifests.length === 0) problems.push("no models/MANIFEST.md was found");
  return problems;
}
