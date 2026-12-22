-- @scan itemIndexItems: the caller wants each record
select d.itemID, d.libraryID, d.key, d.citationKey, d.modified, d.activity,
  s.title, s.shortTitle, s.creators, s.venue, s.year
from itemIndexItems as d
join itemIndex as s on s.rowid = d.itemID
order by d.itemID
