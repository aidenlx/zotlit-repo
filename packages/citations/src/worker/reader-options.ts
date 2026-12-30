import type { Extensions } from "./citation-reader/parser.ts";

import { MARKDOWN_READER } from "#worker/reader.ts";

export const readerOptions: Extensions = {
  bareUris: MARKDOWN_READER.includes("+autolink_bare_uris"),
  exampleLists: !MARKDOWN_READER.includes("-example_lists"),
  blankBeforeBlockquote: !MARKDOWN_READER.includes("-blank_before_blockquote"),
  titleBlock: !MARKDOWN_READER.includes("-pandoc_title_block"),
  yamlBlock: !MARKDOWN_READER.includes("-yaml_metadata_block"),
  simpleTables: !MARKDOWN_READER.includes("-simple_tables"),
  multilineTables: !MARKDOWN_READER.includes("-multiline_tables"),
};
