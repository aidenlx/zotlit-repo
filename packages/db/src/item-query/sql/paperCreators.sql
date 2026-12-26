-- @type fieldMode: CreatorFieldMode
select ic.itemID, c.firstName, c.lastName, c.fieldMode
from itemCreators as ic
join creators as c on c.creatorID = ic.creatorID
where ic.itemID in (select value from json_each(:itemIDs))
  and not exists (select 1 from deletedItems as d where d.itemID = ic.itemID)
order by ic.itemID, ic.orderIndex
