import { Schema } from "effect";
import { execFile } from "node:child_process";
import { constants, copyFile } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export class ReflinkUnsupportedError extends Schema.TaggedError<
  ReflinkUnsupportedError,
  { readonly brand: unique symbol }
>()("ReflinkUnsupportedError", {
  cause: Schema.optionalKey(Schema.UndefinedOr(Schema.Defect())),
}) {
  override get message(): string {
    return "Native reflink is unsupported";
  }
}

/**
 * `newTargetPath` is a path that does not exist yet. On macOS, `cp -c -n` leaves
 * an existing file intact, but it clones into an existing directory. No caller
 * can reach that case, so there is no guard: a staging folder with a hard link
 * adds three file operations to each snapshot, and an `lstat` check is a race.
 */
export async function reflink(
  sourcePath: string,
  newTargetPath: string,
): Promise<void> {
  if (process.platform === "darwin") {
    await reflinkMac(sourcePath, newTargetPath);
    return;
  }
  if (process.platform === "linux") {
    await copyFile(
      sourcePath,
      newTargetPath,
      constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL,
    );
    return;
  }
  throw ReflinkUnsupportedError.make();
}

async function reflinkMac(
  sourcePath: string,
  newTargetPath: string,
): Promise<void> {
  try {
    // Node's clone flags are not a dependable clone primitive on macOS.
    await execFileAsync("cp", ["-c", "-n", sourcePath, newTargetPath]);
  } catch (error) {
    if (isClonefileUnsupported(error))
      throw ReflinkUnsupportedError.make({ cause: error });
    throw error;
  }
}

export function isClonefileUnsupported(error: unknown): boolean {
  const stderr: unknown = (error as { stderr?: unknown } | null | undefined)
    ?.stderr;
  return typeof stderr === "string" && stderr.includes("clonefile failed");
}
