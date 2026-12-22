with recursive doomed(collectionID) as (
  select collectionID from collections where libraryID = :libraryID and key in (select value from json_each(:keys))
  union select child.collectionID from collections as child join doomed on child.parentCollectionID = doomed.collectionID
)
select d.collectionID as id, c.key from doomed as d join collections as c using (collectionID)
