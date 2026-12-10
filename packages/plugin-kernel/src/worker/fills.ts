export interface Floor {
  readonly globals: readonly string[];
  readonly statics: readonly (readonly [owner: string, name: string])[];
  readonly methods: readonly (readonly [owner: string, name: string])[];
}

const present = (owner: unknown, name: string): boolean =>
  (typeof owner === "object" || typeof owner === "function") &&
  owner !== null &&
  Reflect.get(owner, name) !== undefined;

export function missingFloorApis(scope: object, floor: Floor): string[] {
  const missing: string[] = [];
  for (const name of floor.globals)
    if (!present(scope, name)) missing.push(name);
  for (const [owner, name] of floor.statics)
    if (!present(Reflect.get(scope, owner), name))
      missing.push(`${owner}.${name}`);
  for (const [owner, name] of floor.methods) {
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
  floor: Floor,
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
  if (missingFloorApis(scope, floor).length > 0) await pieces.floor();
}
