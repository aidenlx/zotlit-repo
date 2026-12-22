delete from replicaSyncSettings where libraryType = :type and remoteID = :id and key in (
  select key from replicaSyncSettings where libraryType = :type and remoteID = :id order by key limit :limit)
returning key, value
