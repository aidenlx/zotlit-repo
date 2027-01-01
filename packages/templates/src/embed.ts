type LinkHelper = (alias?: string, subpath?: string) => string;

export function embed(
  link: LinkHelper | null | undefined,
  alias?: string,
  subpath?: string,
): string {
  const rendered = link?.(alias, subpath);
  return rendered ? `!${rendered}` : "";
}
