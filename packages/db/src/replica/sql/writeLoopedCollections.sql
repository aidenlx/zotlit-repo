with recursive walk(start, node) as (
  select collectionID, parentCollectionID from collections
  where libraryID = :libraryID and parentCollectionID is not null
  union
  select w.start, p.parentCollectionID from walk as w
  join collections as p on p.collectionID = w.node
  where p.parentCollectionID is not null)
insert or replace into replicaPending (libraryID, objectType, key, parentKey, json)
select :libraryID, 'collection', c.key, p.key, null
from collections as c
join collections as p on p.collectionID = c.parentCollectionID
where c.collectionID in (select start from walk where node = start)
  and not exists (
    select 1 from walk as w join collections as o on o.collectionID = w.node
    where w.start = c.collectionID and w.node != c.collectionID
      and (o.version > c.version or (o.version = c.version and o.key > c.key)))
returning key
