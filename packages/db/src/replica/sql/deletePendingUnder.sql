delete from replicaPending
where libraryID = :libraryID and objectType = 'collection' and key in (
  select key from replicaPending where libraryID = :libraryID and objectType = 'collection'
    and (key in (select value from json_each(:keys)) or parentKey in (select value from json_each(:keys)))
  limit :limit)
