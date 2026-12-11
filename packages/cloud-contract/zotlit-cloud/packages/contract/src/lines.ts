export type WorkerLine = "production" | "beta" | "development";

// Zotero reaches the storage Worker by its WebDAV address; the plugin never calls it.
export const storageOrigins: Record<WorkerLine, string> = {
  production: "https://storage.zotlit.com",
  beta: "https://storage-beta.zotlit.com",
  development: "http://127.0.0.1:8896",
};

export function lineOrigins(line: WorkerLine) {
  const suffix = line === "beta" ? "-beta" : "";
  const local = line === "development";
  const accountOrigin = local
    ? "http://localhost:8898"
    : `https://account${suffix}.zotlit.com`;
  const apiOrigin = local
    ? "http://127.0.0.1:8897"
    : `https://api${suffix}.zotlit.com`;
  return {
    accountOrigin,
    apiOrigin,
    apiAudience: `${apiOrigin}/`,
    issuer: `${accountOrigin}/api/auth`,
  };
}
