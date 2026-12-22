-- @scan collections: Zotero has no index on the parent, and a library has far fewer collections than items
with recursive subtree(collectionID) as (
  select collectionID from collections
  where libraryID = :libraryID and key = :collectionKey
    and collectionID not in (select collectionID from deletedCollections)
  union
  select child.collectionID from collections as child
  join subtree as parent on child.parentCollectionID = parent.collectionID
  where child.collectionID not in (select collectionID from deletedCollections)
), member(itemID) as (
  select m.itemID from subtree
  cross join collectionItems as m on m.collectionID = subtree.collectionID
  where m.itemID not in (select itemID from deletedItems)
)
select n.itemID
from itemNotes as n
where ((n.parentItemID is null and n.itemID in (select itemID from member))
    or n.parentItemID in (select itemID from member))
  and not exists (select 1 from deletedItems as d where d.itemID = n.itemID)
order by n.itemID
