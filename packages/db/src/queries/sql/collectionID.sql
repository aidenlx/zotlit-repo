select collectionID from collections as c
where c.libraryID = :libraryID and c.key = :collectionKey
  and not exists (select 1 from deletedCollections as d where d.collectionID = c.collectionID)
