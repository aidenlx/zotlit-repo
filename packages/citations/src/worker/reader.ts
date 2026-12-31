export const readerOptions = {
  wikilinks_title_after_pipe: true,
  mark: true,
  blank_before_blockquote: false,
  pandoc_title_block: false,
  yaml_metadata_block: false,
  simple_tables: false,
  multiline_tables: false,
  example_lists: false,
  autolink_bare_uris: true,
  grid_tables: false,
} as const;

export const MARKDOWN_READER = `markdown${Object.entries(readerOptions)
  .map(([name, on]) => (on ? "+" : "-") + name)
  .join("")}`;
