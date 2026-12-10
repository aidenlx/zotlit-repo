import { regex } from "@zotlit/config/regex";
import { CONTRACT_VERSION } from "@zotlit/db";
import type { ContractRoot } from "@zotlit/db";
import { serializeTemplateData } from "@zotlit/db/template-data";

export interface TemplateDataExportInput {
  readonly root: object;
  readonly contractRoot: ContractRoot;
  readonly indexedKey: string;
  readonly pluginVersion: string;
  readonly timestamp: string;
}

export interface TemplateDataExport {
  readonly filename: string;
  readonly json: string;
}

const PERSONAL_WEBLINK_ACCOUNT = regex(
  "^(https://www\\.zotero\\.org/)(?!groups/\\d+/items/)[^/]+(?=/items/)",
);

const HOME_FOLDER = regex("([\\\\/](?:users|home)[\\\\/])[^\\\\/]+", "gi");

const PATH_OR_FILE_URL = /^(?:[a-z]:)?[\\/]|file:\/\//i;

const EMAIL =
  /[\p{L}\p{N}_.+-]+(?:@|%40)[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+?(?=[\\/]|%2f|\.[\p{L}\p{N}]{1,8}(?:$|[#?)]))/giu;

function withoutPersonalNames(key: string, value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (key === "authorName") return "author";
  if (key === "weblink")
    return value.replace(PERSONAL_WEBLINK_ACCOUNT, "$1username");
  if (!PATH_OR_FILE_URL.test(value)) return value;
  return value.replaceAll(HOME_FOLDER, "$1username").replaceAll(EMAIL, "email");
}

export function buildTemplateDataExport(
  input: TemplateDataExportInput,
): TemplateDataExport {
  const zt = serializeTemplateData(input.root, input.contractRoot);
  return {
    filename: `zotlit-template-data-${input.indexedKey}-${input.timestamp}.json`,
    json: JSON.stringify(
      {
        templateContractVersion: CONTRACT_VERSION,
        pluginVersion: input.pluginVersion,
        request: { key: input.indexedKey, root: input.contractRoot },
        zt,
      },
      withoutPersonalNames,
      2,
    ),
  };
}
