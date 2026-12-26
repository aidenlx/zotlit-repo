with pdf as (
  select t.rules >= :rules
    and t.textID not in (select textID from pageUnit where tokenizer >= 0 and tokenizer < :tokenizer) as indexed
  from pdfFile as f cross join pdfText as t on t.textID = f.textID
  where f.sourceID = :sourceID and t.version = :version and t.textPages > 0)
select
  coalesce(sum(indexed), 0) as searchable,
  coalesce(sum(not indexed), 0) as unindexed
from pdf
