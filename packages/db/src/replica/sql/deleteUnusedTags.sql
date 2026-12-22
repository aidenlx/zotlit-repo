delete from tags
where tagID in (select value from json_each(:tagIDs))
  and not exists (select 1 from itemTags as t where t.tagID = tags.tagID)
