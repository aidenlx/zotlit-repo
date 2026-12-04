import { Result, SemVer } from "effect";

export function meetsMinimumVersion(
  version: string | undefined,
  minimum: string | SemVer.SemVer,
): boolean {
  const parsed = SemVer.parse(version ?? "");
  const floor =
    typeof minimum === "string" ? SemVer.parseUnsafe(minimum) : minimum;
  return (
    Result.isSuccess(parsed) &&
    SemVer.isGreaterThanOrEqualTo(parsed.success, floor)
  );
}
