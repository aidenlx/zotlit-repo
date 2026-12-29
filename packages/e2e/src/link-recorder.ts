import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

export async function installLinkRecorder({
  dataHome,
  configHome,
  schemes,
  forwardCommand,
}: {
  dataHome: string;
  configHome: string;
  schemes: readonly string[];
  forwardCommand?: readonly string[];
}) {
  const applications = join(dataHome, "applications");
  const id = `zotlit-e2e-${schemes[0]}`;
  const opened = join(applications, `${id}.opened`);
  const command = join(applications, `${id}.sh`);
  const entry = join(applications, `${id}.desktop`);
  const defaults = join(configHome, "mimeapps.list");
  const types = schemes.map((scheme) => `x-scheme-handler/${scheme}`);
  await mkdir(applications, { recursive: true });
  await mkdir(configHome, { recursive: true });
  await writeFile(opened, "");
  await writeFile(
    command,
    [
      "#!/bin/sh",
      `echo "$1" >> ${quoted(opened)}`,
      ...(forwardCommand
        ? [`exec ${forwardCommand.map(quoted).join(" ")} "$1"`]
        : []),
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  await writeFile(
    entry,
    `[Desktop Entry]\nType=Application\nName=${id}\nExec=${command} %u\nMimeType=${types.join(";")};\n`,
  );
  await writeFile(
    defaults,
    [
      "[Default Applications]",
      ...types.map((type) => `${type}=${id}.desktop`),
      "",
    ].join("\n"),
  );
  return {
    opened: async () =>
      (await readFile(opened, "utf8")).split("\n").filter(Boolean),
    [Symbol.asyncDispose]: async () => {
      for (const file of [defaults, entry, command, opened])
        await rm(file, { force: true });
    },
  };
}
