export type WorkerLine = "production" | "beta" | "development";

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
