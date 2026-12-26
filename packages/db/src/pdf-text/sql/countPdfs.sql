-- `pdfs` holds the item IDs of each file state.
with pdf as (
  select case
    when g.key = 'unread' then 'unread'
    when t.textPages = 0 then 'noText'
    when t.textID in (select textID from pageUnit where tokenizer >= 0 and tokenizer < :tokenizer) then 'unindexed'
    when t.rules >= :rules then 'searchable'
    when t.rules < :rules then 'unindexed'
    when g.key = 'missing' then 'fileMissing'
    when g.key = 'failed' then 'noText'
    else 'unread'
  end as state
  from json_each(:pdfs) as g
  cross join json_each(g.value) as p
  left join pdfFile as f on f.sourceID = :sourceID and f.itemID = p.value
  left join pdfText as t on t.textID = f.textID and t.version = :version)
select
  coalesce(sum(state = 'searchable'), 0) as searchable,
  coalesce(sum(state = 'unindexed'), 0) as unindexed,
  coalesce(sum(state = 'unread'), 0) as unread,
  coalesce(sum(state = 'noText'), 0) as noText,
  coalesce(sum(state = 'fileMissing'), 0) as fileMissing
from pdf
