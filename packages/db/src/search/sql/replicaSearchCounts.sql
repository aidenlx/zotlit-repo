select
  (select count(*) from itemIndexItems) as done,
  (select count(*) from itemIndexPending) as pending,
  (select value from itemIndexMeta where key = 'total') as total
