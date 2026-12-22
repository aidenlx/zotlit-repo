select
  (select value from unitIndexMeta where key = 'version') as version,
  (select value from unitIndexMeta where key = 'tokenizer') as tokenizer,
  (select value from itemIndexMeta where key = 'tokenizer') as itemTokenizer,
  (select value from unitIndexMeta where key = 'cursor') as cursor
