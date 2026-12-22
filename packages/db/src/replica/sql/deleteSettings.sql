delete from replicaSyncSettings where libraryType = :type and remoteID = :id and key in (
  select key from replicaSyncSettings where libraryType = :type and remoteID = :id limit :limit)
