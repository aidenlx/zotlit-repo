select max(itemID) as high from (
  select itemID from replicaBuildSearch where itemID > :after order by itemID limit :limit)
