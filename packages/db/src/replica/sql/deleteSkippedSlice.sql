delete from replicaSkipped where libraryID = :libraryID and key in (
  select key from replicaSkipped where libraryID = :libraryID limit :limit)
