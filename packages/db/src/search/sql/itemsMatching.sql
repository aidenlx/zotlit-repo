select d.itemID, d.libraryID
from (select rowid from itemIndex where itemIndex match :match limit :limit) as s
cross join itemIndexItems as d on d.itemID = s.rowid
