select itemID, collectionID
from collectionItems
where itemID in (select value from json_each(:itemIDs))
