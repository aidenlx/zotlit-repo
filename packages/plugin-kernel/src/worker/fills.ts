const FLOOR_GLOBALS = [
  "Temporal",
  "URLPattern",
  "DisposableStack",
  "AsyncDisposableStack",
  "SuppressedError",
  "Iterator",
] as const;

const FLOOR_STATICS = [
  ["Symbol", "dispose"],
  ["Symbol", "asyncDispose"],
  ["RegExp", "escape"],
  ["Error", "isError"],
] as const;

const FLOOR_METHODS = [
  ...(
    [
      "union",
      "intersection",
      "difference",
      "symmetricDifference",
      "isSubsetOf",
      "isSupersetOf",
      "isDisjointFrom",
    ] as const
  ).map((name) => ["Set", name] as const),
  ...(
    [
      "map",
      "filter",
      "take",
      "drop",
      "flatMap",
      "reduce",
      "toArray",
      "forEach",
      "some",
      "every",
      "find",
    ] as const
  ).map((name) => ["Iterator", name] as const),
] as const;

const present = (owner: unknown, name: string): boolean =>
  (typeof owner === "object" || typeof owner === "function") &&
  owner !== null &&
  Reflect.get(owner, name) !== undefined;

export function missingFloorApis(scope: object): string[] {
  const missing: string[] = [];
  for (const name of FLOOR_GLOBALS)
    if (!present(scope, name)) missing.push(name);
  for (const [owner, name] of FLOOR_STATICS)
    if (!present(Reflect.get(scope, owner), name))
      missing.push(`${owner}.${name}`);
  for (const [owner, name] of FLOOR_METHODS) {
    const ctor: unknown = Reflect.get(scope, owner);
    const proto: unknown = present(ctor, "prototype")
      ? Reflect.get(ctor as object, "prototype")
      : undefined;
    if (!present(proto, name)) missing.push(`${owner}.prototype.${name}`);
  }
  return missing;
}

export interface FillPieces {
  readonly floor: () => void | Promise<void>;
}

export async function fillMissing(
  scope: object,
  pieces: FillPieces,
): Promise<void> {
  const error: unknown = Reflect.get(scope, "Error");
  if (
    typeof error === "function" &&
    typeof Reflect.get(error, "captureStackTrace") !== "function"
  ) {
    Object.defineProperty(error, "captureStackTrace", {
      value: () => undefined,
      writable: true,
      configurable: true,
    });
  }
  if (missingFloorApis(scope).length > 0) await pieces.floor();
}
