import { Effect } from "effect";

import { attachmentFolderPath } from "@zotlit/obsidian-kit/attachment-folder.ts";
import { joinFolderPath } from "@zotlit/obsidian-kit/ensure-folder.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { basename } from "@zotlit/plugin-kernel/vault-path.ts";
import type {} from "@zotlit/plugin-services/core/attachment-import/settings.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";

import type { ExcerptInputs } from "./contract.ts";
import { excerptAssetIdentity } from "./contract.ts";
import { excerptKey } from "./key.ts";
import type { MaterializedExcerpt } from "./note-excerpts.ts";
import type { ReferencedExcerpts } from "./references.ts";

import {
  EXCERPT_IMAGE_EXTENSIONS,
  WEBP_FORMAT,
} from "#core/excerpt-image/format.ts";

export interface ExcerptPlace {
  readonly settings: Readonly<Settings>;
  readonly notePath: string;
  readonly previous?: ReferencedExcerpts;
}

export const vaultExcerpt = Effect.fnUntraced(function* (
  inputs: ExcerptInputs,
  { settings, notePath, previous }: ExcerptPlace,
) {
  const vault = yield* Vault;
  const folder = yield* attachmentFolderPath(
    settings["attachment.folder-path"],
    notePath,
  );
  const identity = excerptAssetIdentity(
    inputs.attachmentKey,
    inputs.annotation.key,
  );
  const name = `zotlit-excerpt-${identity}-${excerptKey(inputs)}`;
  const pathOf = (extension: string) =>
    joinFolderPath(folder, `${name}.${extension}`);
  const fileNames = Array.from(
    EXCERPT_IMAGE_EXTENSIONS,
    (extension) => `${name}.${extension}`,
  );
  const isThisImage = (link: string) => fileNames.includes(basename(link));
  const linked = previous?.paths.find(isThisImage);
  let existing: Extract<MaterializedExcerpt, { kind: "reused" }> | undefined =
    linked === undefined ? undefined : { kind: "reused", path: linked };
  for (const extension of EXCERPT_IMAGE_EXTENSIONS) {
    const path = pathOf(extension);
    if (existing === undefined && (yield* vault.getFileByPath(path)))
      existing = { kind: "reused", path };
  }
  const linkpath = previous?.vaultLinksWithoutFile.find(isThisImage);
  const kept: MaterializedExcerpt | undefined =
    linkpath === undefined ? undefined : { kind: "kept", linkpath };
  return {
    pathOf,
    plannedPath: pathOf(WEBP_FORMAT.extension),
    existing,
    kept,
  };
});
