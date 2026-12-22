delete from replicaPending
where libraryID = :libraryID and objectType = 'collection' and key in (
  select key from replicaPending
  where libraryID = :libraryID and objectType = 'collection' and parentKey in (select value from json_each(:parents))
  limit :limit)
returning key, parentKey
