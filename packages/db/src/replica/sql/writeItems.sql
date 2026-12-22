insert into items (itemTypeID, dateAdded, dateModified, clientDateModified, libraryID, key, version, synced)
select value ->> 1, value ->> 2, value ->> 3, value ->> 3, :libraryID, value ->> 0, value ->> 4, 1
from json_each(:rows) where true
on conflict (libraryID, key) do update set itemTypeID = excluded.itemTypeID, dateAdded = excluded.dateAdded,
  dateModified = excluded.dateModified, clientDateModified = excluded.clientDateModified,
  version = excluded.version, synced = 1
returning key, itemID as id
