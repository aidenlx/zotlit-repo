/**
 * What the Developer policies of Obsidian allow only when the README of the
 * plugin tells it. Each entry is a callout of the README, by its bold title,
 * with the words that the callout must keep.
 */
const DISCLOSURES = {
  "Account and payment": [
    "needs a ZotLit account",
    "paid plan, ZotLit Cloud Sync",
    "Zotero file sync",
  ],
  "Network use": [
    "ZotLit Cloud account",
    "PDF text in ZotLit Cloud",
    "This is off until you turn it on",
    "Zotero file sync with ZotLit Cloud",
    "Zotero, not ZotLit, then uploads the attachment files",
    "Zotero online library",
    "WebDAV",
    "GitHub",
    "https://zotlit.com/privacy",
    "two local servers",
  ],
} as const;

export function checkReadmeDisclosures(readme: string): string[] {
  const callouts = readme.split("> [!IMPORTANT]\n").map((part) => {
    const lines = part.split("\n");
    const end = lines.findIndex((line) => !line.startsWith(">"));
    return lines.slice(0, end).join("\n");
  });
  return Object.entries(DISCLOSURES).flatMap(([title, words]) => {
    const callout =
      callouts.find((text) => text.startsWith(`> **${title}**\n`)) ?? "";
    return words
      .filter((word) => !callout.includes(word))
      .map(
        (word) =>
          `README.md does not say "${word}" under "${title}": Obsidian lists a plugin only when its README discloses accounts, payment and network use. Restore the text, or change packages/scripts/lib/readme-disclosures.ts when the plugin no longer does this.`,
      );
  });
}
