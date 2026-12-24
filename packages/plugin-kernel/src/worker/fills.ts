/** The APIs that each module fills, by their path from the global scope. */
export type Floor = Readonly<
  Record<string, readonly [string, ...(readonly string[])]>
>;

export const floorApis = (floor: Floor): string[] =>
  Object.values(floor).flat();

const valueAt = (scope: object, api: string): unknown =>
  api
    .split(".")
    .reduce<unknown>(
      (owner, name) => (owner as Record<string, unknown> | undefined)?.[name],
      scope,
    );

export const missingFloorApis = (scope: object, floor: Floor): string[] =>
  floorApis(floor).filter((api) => valueAt(scope, api) === undefined);

export interface FillPieces {
  readonly floor: () => void | Promise<void>;
}

export async function fillMissing(
  scope: object,
  floor: Floor,
  pieces: FillPieces,
): Promise<void> {
  if (missingFloorApis(scope, floor).length > 0) await pieces.floor();
}
