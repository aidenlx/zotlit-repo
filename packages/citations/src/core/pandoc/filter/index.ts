import { MARKDOWN_READER } from "#worker/reader.ts";

export const pandocDefaults = `from: ${MARKDOWN_READER}
filters:
  - \${.}/zotlit-cite.lua
  - citeproc
`;

export { PANDOC_DEFAULTS_FILENAME, PANDOC_FILTER_FILENAME } from "./names.ts";
