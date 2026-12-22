select c.collectionID, c.collectionName, c.parentCollectionID, c.key
from collections as c
where c.libraryID = :libraryID
  and not exists (select 1 from deletedCollections as d where d.collectionID = c.collectionID)
