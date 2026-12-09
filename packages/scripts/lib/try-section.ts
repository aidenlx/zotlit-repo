export const TRY_HEADING = "试用";

const UI_FILE = /\.(tsx|css)$/;
const PRODUCT_ROOT =
  /^(apps\/(obsidian|reader|zotero)|packages\/(?!e2e\/|scripts\/))/;
const TEST_PATH =
  /(\.test\.|\.spec\.|\/__fixtures__\/|\/__mocks__\/|\/tests?\/)/;

export function interactionFiles(paths: readonly string[]): string[] {
  return paths.filter(
    (path) =>
      path.startsWith("messages/") ||
      (PRODUCT_ROOT.test(path) && UI_FILE.test(path) && !TEST_PATH.test(path)),
  );
}

export function trySection(body: string): string | undefined {
  const lines = body.replaceAll(/<!--[\s\S]*?-->/g, "").split(/\r?\n/);
  const start = lines.findIndex((line) =>
    new RegExp(`^##\\s+${TRY_HEADING}\\s*$`).test(line.trim()),
  );
  if (start === -1) return undefined;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,2}\s/.test(line.trim()));
  const text = (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
  return text === "" ? undefined : text;
}

export type TrySectionVerdict =
  | { readonly ok: true; readonly reason: string }
  | { readonly ok: false; readonly reason: string };

export function checkTrySection(
  body: string,
  paths: readonly string[],
): TrySectionVerdict {
  const changed = interactionFiles(paths);
  if (changed.length === 0) {
    return {
      ok: true,
      reason:
        "The pull request changes no interface file, so it needs no 试用 section.",
    };
  }
  const listed = changed.slice(0, 10).join("\n  ");
  if (trySection(body) === undefined) {
    return {
      ok: false,
      reason: `The pull request changes interface files, so its description needs a filled "## ${TRY_HEADING}" section: what is new, where to find it, how to try it, and what to expect.\n  ${listed}`,
    };
  }
  return {
    ok: true,
    reason: `The pull request changes interface files and has a filled 试用 section.\n  ${listed}`,
  };
}
