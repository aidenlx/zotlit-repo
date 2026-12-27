export function bothComments(
  mine: string | null,
  zotero: string | null,
): string {
  const words = new Set([mine, zotero].filter((comment) => comment));
  return [...words].join("\n\n");
}
