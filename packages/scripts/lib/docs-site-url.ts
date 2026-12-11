export function parseDocsSiteUrl(value: string | undefined): string {
  const fallback = "https://zotlit.com";
  if (!value) return fallback;
  if (!URL.canParse(value)) {
    throw new Error(
      `DOCS_SITE_URL must be an absolute origin such as ${fallback}, got ${JSON.stringify(value)}`,
    );
  }
  const url = new URL(value);
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error(
      `DOCS_SITE_URL must be an origin with no path, got ${JSON.stringify(value)}`,
    );
  }
  return url.origin;
}
