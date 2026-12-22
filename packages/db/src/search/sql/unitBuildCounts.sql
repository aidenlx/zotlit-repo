-- @scan items: the progress of a build counts all items
select
  (select count(*) from items where itemID <= :cursor) as done,
  (select count(*) from items) as total
