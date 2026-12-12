export type WorkerLine = "production" | "beta" | "development";

export const ZOTLIT_DAV_NAMESPACE = "https://zotlit.com/ns/webdav";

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
    pricingUrl: `${accountOrigin}/billing`,
    filesUrl: `${accountOrigin}/files`,
    apiAudience: `${apiOrigin}/`,
    issuer: `${accountOrigin}/api/auth`,
  };
}
