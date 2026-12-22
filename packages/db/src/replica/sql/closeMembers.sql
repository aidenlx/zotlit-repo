insert into collectionItems (collectionID, itemID, orderIndex)
select collectionID, itemID, (select coalesce(max(orderIndex) + 1, 0) from collectionItems as x
    where x.collectionID = m.collectionID) + row_number() over (partition by collectionID order by seq) - 1
from replicaBuildMembers as m
where seq > :after and seq <= :high
