export type Requirements = {
  readonly needed: readonly string[];
  readonly versions: Readonly<Record<string, string>>;
};

const VERSIONED = /^([A-Z][A-Z0-9]*)_(\d+(?:\.\d+)*)$/u;

export function compareVersions(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

export function elfRequirements(objdump: string): Requirements {
  const needed: string[] = [];
  const versions: Record<string, string> = {};
  let references = false;
  for (const line of objdump.split("\n")) {
    const fields = line.trim().split(/\s+/u);
    if (fields[0] === "NEEDED" && fields[1] !== undefined)
      needed.push(fields[1]);
    if (line.startsWith("Version References")) references = true;
    else if (line.length > 0 && !line.startsWith(" ")) references = false;
    const tag = references ? VERSIONED.exec(fields.at(-1) ?? "") : null;
    if (tag?.[1] === undefined || tag[2] === undefined) continue;
    const highest = versions[tag[1]];
    if (highest === undefined || compareVersions(tag[2], highest) > 0)
      versions[tag[1]] = tag[2];
  }
  return { needed, versions };
}

export function peImports(readobj: string): string[] {
  const lines = readobj.split("\n").map((line) => line.trim());
  const names = lines.flatMap((line, index) => {
    const next = lines[index + 1] ?? "";
    return (line === "Import {" || line === "DelayImport {") &&
      next.startsWith("Name: ")
      ? [next.slice("Name: ".length)]
      : [];
  });
  return [...new Set(names)];
}

export function linuxFailures(
  ours: Requirements,
  electron: Requirements,
): string[] {
  const failures = ours.needed
    .filter((library) => !electron.needed.includes(library))
    .map((library) => `needs ${library}, which Electron does not need`);
  for (const [family, version] of Object.entries(ours.versions)) {
    const floor = electron.versions[family];
    if (floor === undefined)
      failures.push(
        `needs ${family}_${version}, and Electron needs no ${family} version`,
      );
    else if (compareVersions(version, floor) > 0)
      failures.push(
        `needs ${family}_${version}, above the ${family}_${floor} that Electron needs`,
      );
  }
  return failures;
}

export function windowsFailures(
  imports: readonly string[],
  electron: readonly string[],
): string[] {
  const allowed = new Set(electron.map((name) => name.toLowerCase()));
  return imports
    .filter((name) => !allowed.has(name.toLowerCase()))
    .map((name) => `imports ${name}, which electron.exe does not import`);
}
