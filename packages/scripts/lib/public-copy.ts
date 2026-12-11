export function cliKeyProblems(keys: readonly string[]): string[] {
  return keys
    .filter((key) => key.startsWith("cli_"))
    .map(
      (key) =>
        `${key}: write the text of a zotlit:* command as an English literal beside its handler (zotlit-messages/no-message-in-cli), and remove this key from every locale in messages/.`,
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
