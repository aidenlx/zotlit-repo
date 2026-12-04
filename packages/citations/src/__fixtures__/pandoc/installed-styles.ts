import type { InstalledCslStyle } from "#core/pandoc/csl-style.ts";
import { Effect, FileSystem } from "effect";
import { basename, join } from "node:path";

function styleXml({ id, title }: InstalledCslStyle): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0">',
    "  <info>",
    `    <title>${title}</title>`,
    `    <id>${id}</id>`,
    `    <link href="${id}" rel="self"/>`,
    "  </info>",
    `  <bibliography><layout><text value="${id}"/></layout></bibliography>`,
    "</style>",
  ].join("\n");
}

export function installedStylesFileSystem(
  dataDir: string,
  styles: () => readonly InstalledCslStyle[],
): FileSystem.FileSystem {
  const dir = join(dataDir, "styles");
  const filenames = () => styles().map((_, index) => `${index}.csl`);
  return FileSystem.makeNoop({
    readDirectory: (path) =>
      Effect.succeed(path === dir ? filenames() : []),
    readFileString: (path) =>
      Effect.succeed(styleXml(styles()[Number(basename(path, ".csl"))]!)),
  });
}
