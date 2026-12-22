delete from replicaPending where libraryID = :libraryID and (objectType, key) in (
  select objectType, key from replicaPending where libraryID = :libraryID limit :limit)
