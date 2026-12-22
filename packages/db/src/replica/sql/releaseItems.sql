delete from replicaPending
where libraryID = :libraryID and objectType = 'item' and key in (
  select key from replicaPending
  where libraryID = :libraryID and objectType = 'item' and parentKey in (select value from json_each(:parents))
  limit :limit)
returning json
