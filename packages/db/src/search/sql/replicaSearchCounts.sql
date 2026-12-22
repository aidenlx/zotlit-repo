-- @scan itemIndexItems: the count of all indexed items
-- @scan itemIndexPending: the count of all waiting items
select
  (select count(*) from itemIndexItems) as done,
  (select count(*) from itemIndexPending) as pending,
  (select value from itemIndexMeta where key = 'total') as total
