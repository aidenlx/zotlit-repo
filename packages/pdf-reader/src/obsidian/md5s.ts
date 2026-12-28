import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { App } from "obsidian";

export interface FileVersion {
  readonly path: string;
  readonly size: number;
  readonly mtime: number;
}

const KEY = "zotlit-pdf:md5s";
const KEPT = 200;

const decodeMd5s = Schema.decodeUnknownOption(
  Schema.Array(
    Schema.Struct({
      path: Schema.String,
      size: Schema.Finite,
      mtime: Schema.Finite,
      md5: Schema.String,
    }),
  ),
);

const stored = (app: App) =>
  Option.getOrElse(decodeMd5s(app.loadLocalStorage(KEY)), () => []);

export function sameVersion(a: FileVersion, b: FileVersion): boolean {
  return a.path === b.path && a.size === b.size && a.mtime === b.mtime;
}

export function storedMd5(app: App, file: FileVersion): string | undefined {
  return stored(app).find((entry) => sameVersion(entry, file))?.md5;
}

export function storeMd5(
  app: App,
  { path, size, mtime }: FileVersion,
  md5: string,
): void {
  const others = stored(app).filter((entry) => entry.path !== path);
  app.saveLocalStorage(
    KEY,
    [{ path, size, mtime, md5 }, ...others].slice(0, KEPT),
  );
}
