insert into replicaPending (libraryID, objectType, key, parentKey, json)
select :libraryID, 'collection', j.value ->> 0, j.value ->> 3, null
from json_each(:rows) as j
where j.value ->> 3 is not null and not exists (
  select 1 from collections as p where p.libraryID = :libraryID and p.key = j.value ->> 3)
returning key, parentKey
