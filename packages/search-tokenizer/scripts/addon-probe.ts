export interface AddonProbe {
  readonly library: string;
  readonly large: string;
  readonly small: string;
  readonly unfinished: readonly string[];
}

export function startClones({ library, small, unfinished }: AddonProbe): void {
  const addon = { exports: {} };
  process.dlopen(addon, library);
  const { cloneFile } = addon.exports as {
    cloneFile: (source: string, target: string) => Promise<void>;
  };
  for (const target of unfinished) void cloneFile(small, target);
}

export async function addonFailure(
  { library, large, small, unfinished }: AddonProbe,
  context: string,
): Promise<string | undefined> {
  const fs = process.getBuiltinModule("node:fs");
  const { setTimeout } = process.getBuiltinModule("node:timers/promises");
  const { createHash } = process.getBuiltinModule("node:crypto");
  const { EEXIST, ENOENT } =
    process.getBuiltinModule("node:os").constants.errno;
  const addon = { exports: {} };
  process.dlopen(addon, library);
  const { cloneFile } = addon.exports as {
    cloneFile: (source: unknown, target: unknown) => Promise<void>;
  };
  const sha256 = (path: string) =>
    createHash("sha256").update(fs.readFileSync(path)).digest("hex");
  const freeBytes = () => {
    const { bavail, bsize } = fs.statfsSync(large);
    return bavail * bsize;
  };
  const errnoOf = (source: string, target: string) =>
    cloneFile(source, target).then(
      () => 0,
      ({ errno }: { errno: number }) => errno,
    );

  while (!unfinished.every((path) => fs.existsSync(path))) await setTimeout(20);

  const target = `${large}.${context}`;
  const expected = sha256(large);
  const before = freeBytes();
  await cloneFile(large, target);
  const used = before - freeBytes();
  if (used >= fs.statSync(large).size / 2)
    return `the clone took ${used} bytes of free space`;
  if (sha256(target) !== expected)
    return "the clone has other bytes than its source";

  fs.writeFileSync(target, context);
  if (sha256(large) !== expected)
    return "a write to the clone changed its source";
  const existing = await errnoOf(large, target);
  if (existing !== EEXIST)
    return `a clone to a file that exists gave errno ${existing}, not ${EEXIST}`;
  if (fs.readFileSync(target, "utf8") !== context)
    return "a clone to a file that exists changed that file";
  const missing = await errnoOf(`${target}.none`, `${target}.of-none`);
  if (missing !== ENOENT)
    return `a clone of no file gave errno ${missing}, not ${ENOENT}`;

  try {
    await cloneFile(large, 1);
    return "a target that is not a string gave no error";
  } catch (error) {
    if (!(error instanceof TypeError))
      return `a target that is not a string gave ${String(error)}, not a TypeError`;
  }

  const clones = Array.from(
    { length: 100 },
    (_, index) => `${small}.${context}.${index}`,
  );
  await Promise.all(clones.map((clone) => cloneFile(small, clone)));
  const smallSha256 = sha256(small);
  const differing = clones.filter((clone) => sha256(clone) !== smallSha256);
  return differing.length > 0
    ? `${differing.length} of ${clones.length} clones made at once have other bytes than their source`
    : undefined;
}
