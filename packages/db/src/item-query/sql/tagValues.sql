-- @type type: TagType
select it.itemID, it.tagID, t.name, it.type
from itemTags as it
join items as i on i.itemID = it.itemID
join tags as t on t.tagID = it.tagID
where (it.itemID, it.tagID) > (:afterItemID, :afterTagID)
  and it.itemID <= :throughItemID
  and +i.libraryID = :libraryID
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
order by it.itemID, it.tagID
limit :limit
