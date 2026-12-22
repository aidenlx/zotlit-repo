-- @scan collections: Zotero has no index on the parent, and a library has far fewer collections than items
with recursive subtree(collectionID) as (
  select collectionID from collections
  where libraryID = :libraryID and key = :collectionKey
    and collectionID not in (select collectionID from deletedCollections)
  union
  select child.collectionID from collections as child
  join subtree as parent on child.parentCollectionID = parent.collectionID
  where child.collectionID not in (select collectionID from deletedCollections)
)
select i.itemID
from items as i
join itemTypes as t on t.itemTypeID = i.itemTypeID
where i.itemID in (
    select m.itemID from subtree
    cross join collectionItems as m on m.collectionID = subtree.collectionID
    where m.itemID not in (select itemID from deletedItems))
  and t.typeName not in ('attachment', 'note', 'annotation')
order by i.dateModified desc
