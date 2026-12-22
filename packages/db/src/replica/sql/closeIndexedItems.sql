insert into itemIndexItems (itemID, libraryID, key, citationKey, modified, activity)
select s.itemID, s.libraryID, s.key, s.citationKey, s.modified, unixepoch(i.dateAdded) * 1000
from replicaBuildSearch as s
join items as i on i.itemID = s.itemID
where s.itemID > :after and s.itemID <= :high
order by s.itemID
