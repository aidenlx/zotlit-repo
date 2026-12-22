select count(*) as rows
from itemIndexItems
where libraryID in (select value from json_each(:libraryIDs))
