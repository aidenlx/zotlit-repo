select
  coalesce((select value from itemIndexMeta where key = 'index') = :version
    and (select value from itemIndexMeta where key = 'tokenizer') = :tokenizer, 0) as current,
  exists (select 1 from sqlite_master where type = 'table' and name = 'itemIndexPending') as queued
