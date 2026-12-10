/**
 * The origin of the docs site that a plugin build links to. A release build
 * sets `DOCS_SITE_URL` to the origin of its release line; any other build
 * links to zotlit.com.
 */
export function parseDocsSiteUrl(value: string | undefined): string {
  const fallback = "https://zotlit.com";
  if (!value) return fallback;
  const url = new URL(value);
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error(
      `DOCS_SITE_URL must be an origin with no path, got ${JSON.stringify(value)}`,
    );
  }
  return url.origin;
}
