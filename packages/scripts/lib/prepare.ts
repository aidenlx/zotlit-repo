export const PATCH_COMMAND =
  "effect-tsgo patch --no-typescript --oxlint --tsrs";

export function prepare(
  run: (command: string) => number | null,
  report: (message: string) => void,
): number {
  const status = run(PATCH_COMMAND);
  if (status !== 0) {
    report(
      `\`${PATCH_COMMAND}\` failed (exit ${status}). Without the patch, oxlint does not run the effecttsgo rules. Read the error above, fix it, then run pnpm install again.`,
    );
    return 1;
  }
  run("lefthook install");
  return 0;
}
