-- @scan items: the count of all items
-- The libraries of the list hold more than one eighth of the items. A pass over
-- all items reads that many in the time of one read through the index.
select exists (
  select 1 from json_each(:since) as m
  cross join items as i on i.libraryID = m.value ->> 0
  limit 1 offset (select count(*) from items) / 8) as many
