insert into collections (collectionName, parentCollectionID, clientDateModified, libraryID, key, version, synced)
select value ->> 1, null, :writtenAt, :libraryID, value ->> 0, value ->> 2, 1
from json_each(:rows) where true
on conflict (libraryID, key) do update set collectionName = excluded.collectionName,
  version = excluded.version, synced = 1
returning key, collectionID as id
