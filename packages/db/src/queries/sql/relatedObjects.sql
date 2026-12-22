select r.object
from itemRelations as r
join relationPredicates as p on p.predicateID = r.predicateID
where r.itemID = :itemID and p.predicate = 'dc:relation'
