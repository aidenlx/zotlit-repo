export type ProxyChoice = "system" | "none" | { readonly origin: string };

export function proxyOriginOf(entered: string): string | null {
  const text = entered.trim();
  const url = URL.parse(text.includes("://") ? text : `http://${text}`);
  if (url?.protocol !== "http:" && url?.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  return url.pathname === "/" && !url.search && !url.hash ? url.origin : null;
}
