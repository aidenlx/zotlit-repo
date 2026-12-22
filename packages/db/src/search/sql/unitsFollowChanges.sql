select (select value from unitIndexMeta where key = 'version') = :version
  and not exists (select 1 from unitIndexMeta where key = 'cursor' and value = 0) as writes
