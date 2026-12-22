-- @scan itemIndexItems: the page shows the exact count, and the Item Index has one short row for each item
select count(*) as rows
from itemIndexItems
where libraryID in (select value from json_each(:libraryIDs))
