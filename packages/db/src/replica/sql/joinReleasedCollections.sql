update collections set parentCollectionID = (
  select p.collectionID from collections as p where p.libraryID = :libraryID and p.key = j.value ->> 1)
from json_each(:rows) as j
where collections.collectionID = (
  select c.collectionID from collections as c where c.libraryID = :libraryID and c.key = j.value ->> 0)
