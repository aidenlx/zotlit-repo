select max(itemID) as high, count(*) as count
from (select itemID from items where itemID > :after order by itemID limit :limit)
