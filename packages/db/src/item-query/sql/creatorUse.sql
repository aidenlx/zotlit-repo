-- @scan itemCreators: Zotero has no index on creatorID, and the read stops at the first use
select ic.creatorID
from itemCreators as ic
join items as i on i.itemID = ic.itemID
where ic.creatorID in (select value from json_each(:creatorIDs))
  and +i.libraryID in (select value from json_each(:libraryIDs))
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
limit 1
