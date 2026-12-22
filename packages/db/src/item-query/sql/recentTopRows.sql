select itemID, libraryID, key, activity
from itemIndexItems
where libraryID in (select value from json_each(:libraryIDs))
order by activity desc, key
limit :limit
