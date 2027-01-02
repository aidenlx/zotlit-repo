-- No topLevelItems here: a scan has hundreds of pages, and each one would build the view's list of standalone files.
select i.itemID, i.key, i.libraryID,
  unixepoch(i.dateAdded) * 1000 as dateAdded,
  unixepoch(i.dateModified) * 1000 as dateModified,
  a.lastRead * 1000 as lastRead,
  a.parentItemID, p.key as parentKey, t.typeName as parentItemType,
  unixepoch(p.dateAdded) * 1000 as parentDateAdded,
  unixepoch(p.dateModified) * 1000 as parentDateModified
from items as i
join itemAttachments as a on a.itemID = i.itemID
join items as p on p.itemID = coalesce(a.parentItemID, a.itemID)
join itemTypesCombined as t on t.itemTypeID = p.itemTypeID
where +i.libraryID = :libraryID
  and i.itemID > :afterItemID and i.itemID <= :throughItemID
  and (a.parentItemID is null or t.typeName not in ('attachment', 'note', 'annotation'))
  and a.linkMode in (0, 1, 2, 3)
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)
order by i.itemID
limit :limit
