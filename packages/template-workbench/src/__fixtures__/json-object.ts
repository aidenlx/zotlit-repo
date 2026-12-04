const isJsonObject = <T extends object>(value: unknown): value is T =>
  typeof value === "object" && value !== null;

export function parseJsonObject<T extends object>(text: string): T {
  const parsed: unknown = JSON.parse(text);
  if (!isJsonObject<T>(parsed))
    throw new Error(`Expected a JSON object: ${text}`);
  return parsed;
}
