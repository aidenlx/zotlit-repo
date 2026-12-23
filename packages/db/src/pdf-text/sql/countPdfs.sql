with pdf as (
  select case
    when p.value ->> 'file' = 'unread' then 'unread'
    when t.textPages = 0 then 'noText'
    when t.rules >= :rules then 'searchable'
    when t.rules < :rules then 'unindexed'
    when p.value ->> 'file' = 'missing' then 'fileMissing'
    when p.value ->> 'file' = 'failed' then 'noText'
    else 'unread'
  end as state
  from json_each(:pdfs) as p
  left join pdfFile as f on f.sourceID = :sourceID and f.itemID = p.value ->> 'itemID'
  left join pdfText as t on t.textID = f.textID and t.version = :version)
select
  coalesce(sum(state = 'searchable'), 0) as searchable,
  coalesce(sum(state = 'unindexed'), 0) as unindexed,
  coalesce(sum(state = 'unread'), 0) as unread,
  coalesce(sum(state = 'noText'), 0) as noText,
  coalesce(sum(state = 'fileMissing'), 0) as fileMissing
from pdf
