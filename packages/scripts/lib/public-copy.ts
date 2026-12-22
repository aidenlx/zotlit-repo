const REFUSED_KEY_PREFIXES = {
  cli_: "write the text of a zotlit:* command as an English literal beside its handler (zotlit-messages/no-message-in-cli), and",
  docs_:
    "the docs site keeps its docs_* messages in messages/ of aidenlx/zotlit-site (ZotLit Home ADR 0011). Add it there, and",
} as const;

export function catalogKeyProblems(keys: readonly string[]): string[] {
  return keys.flatMap((key) =>
    Object.entries(REFUSED_KEY_PREFIXES)
      .filter(([prefix]) => key.startsWith(prefix))
      .map(
        ([, reason]) =>
          `${key}: ${reason} remove this key from every locale in messages/.`,
      ),
  );
}

const SAMPLE = /\bsamples?\b/iu;
const PLACEHOLDER = /\{[^{}]*\}/gu;

function messageTexts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (!Array.isArray(value)) return [];
  return (value as { match?: Record<string, string> }[]).flatMap(({ match }) =>
    Object.values(match ?? {}),
  );
}

export function exampleNameProblems(
  catalog: Readonly<Record<string, unknown>>,
): string[] {
  const { zotero, ...messages } = catalog;
  const entries = [
    ...Object.entries(messages),
    ...Object.entries(zotero ?? {}).map(([key, value]): [string, unknown] => [
      `zotero.${key}`,
      value,
    ]),
  ];
  return entries.flatMap(([key, value]) =>
    messageTexts(value)
      .filter((text) => SAMPLE.test(text.replaceAll(PLACEHOLDER, "")))
      .map(
        (text) =>
          `${key}: write "example" for "sample" in "${text}": public copy calls built-in data an example (policies/vocabulary.md).`,
      ),
  );
}

const OLD_COMPANION_NAME = /\b(?:Zotero companion|companion plugin)\b/giu;

export function companionNameProblems(
  files: readonly { path: string; text: string }[],
): string[] {
  return files.flatMap(({ path, text }) =>
    text
      .split("\n")
      .flatMap((line, index) =>
        [...line.matchAll(OLD_COMPANION_NAME)].map(
          ([name]) =>
            `${path}:${index + 1}: write "ZotLit Companion" for "${name}" ("ZotLit Companion, the Zotero add-on" at its first mention, then "the Companion"; policies/vocabulary.md).`,
        ),
      ),
  );
}
