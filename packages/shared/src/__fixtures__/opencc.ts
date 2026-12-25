/** https://github.com/BYVoid/OpenCC, Apache License 2.0. */
export const OPENCC_COMMIT = "553a89715de7a5dabcd5706b8987179e7fe82eec";

/** Each text of an OpenCC dictionary with its other forms, the usual one first. */
export async function dictionary(
  name: string,
): Promise<ReadonlyMap<string, readonly string[]>> {
  const url = `https://cdn.jsdelivr.net/gh/BYVoid/OpenCC@${OPENCC_COMMIT}/data/dictionary/${name}.txt`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const entries = (await response.text())
    .split("\n")
    .map((line) => line.split("#", 1)[0]!.trim().split(/\s+/u))
    .filter(({ length }) => length > 1)
    .map(([text, ...forms]) => [text!, forms] as const);
  return new Map(entries);
}
