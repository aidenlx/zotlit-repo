import { globSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { VitestPluginContext } from "vitest/node";

const QUOTED_COMMENT_PARAMETER_OR_SOURCE =
  /'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\/|:[A-Za-z_]\w*|\b(?:from|join)\s+[A-Za-z_]\w*/gu;
const HEADER = /^(?:--.*\n)+/u;

function viewsFor(file: string): ReadonlyMap<string, string> {
  const root = /^.*(?=[\\/]src[\\/])/su.exec(file)?.[0];
  if (root === undefined) return new Map();
  return new Map(
    globSync("src/views/*.sql", { cwd: root }).map((view) => [
      basename(view, ".sql"),
      readFileSync(join(root, view), "utf8").replace(HEADER, "").trim(),
    ]),
  );
}

interface SqlStatement {
  text: string;
  parameters: string[];
}

/** The text that the driver runs, and the name of each `?` in it. */
export function sqlStatement(
  source: string,
  views: ReadonlyMap<string, string> = new Map(),
): SqlStatement {
  const parameters: string[] = [];
  const text = source
    .replace(HEADER, "")
    .replaceAll(QUOTED_COMMENT_PARAMETER_OR_SOURCE, (token) => {
      if (token.startsWith(":")) {
        parameters.push(token.slice(1));
        return "?";
      }
      const view = views.get(token.split(/\s+/u).at(-1)!);
      return view === undefined
        ? token
        : token.replace(/\w+$/u, () => `(${view})`);
    });
  return { text: text.trim(), parameters };
}

/** A Zotero database holds no view of ZotLit, so the text holds the query of each view that the file reads. */
export const readSqlFile = (file: string): SqlStatement =>
  sqlStatement(readFileSync(file, "utf8"), viewsFor(file));

export function sqlModule(file: string): string {
  const { text, parameters } = readSqlFile(file);
  return `import { query } from "@zotlit/sqlite";
export const ${basename(file, ".sql")} = /* @__PURE__ */ query(${JSON.stringify(text)}, ${JSON.stringify(parameters)});
`;
}

/** Loads `.sql` files in Vite and Vitest. Node uses `sql-register.ts`. */
export function sqlPlugin() {
  return {
    name: "zotlit-sql",
    /** Vitest keeps a module by the text of its file, which does not hold the views that the file reads. */
    configureVitest: ({ defineCacheKeyGenerator }: VitestPluginContext) =>
      defineCacheKeyGenerator(({ id }) =>
        id.endsWith(".sql") ? sqlModule(id) : null,
      ),
    load: {
      filter: { id: /\.sql$/u },
      handler: (file: string) => ({
        code: sqlModule(file),
        moduleType: "js" as const,
        map: { mappings: "" as const },
      }),
    },
  };
}
