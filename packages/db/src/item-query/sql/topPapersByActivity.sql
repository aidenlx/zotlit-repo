-- @scan itemIndexItems: the index on activity gives the order and holds the rows of the exact count
select itemID, libraryID,
  (select count(*) from itemIndexItems
    where libraryID in (select value from json_each(:libraryIDs))) as papers
from (
  select * from (
    select itemID, libraryID, key, activity
    from itemIndexItems
    where libraryID in (select value from json_each(:libraryIDs))
    order by activity desc, key
    limit :limit)
  union all
  select d.itemID, d.libraryID, d.key,
    max(u.value ->> 2, ifnull(d.activity, u.value ->> 2)) as activity
  from json_each(:uses) as u
  cross join itemIndexItems as d on d.key = u.value ->> 1 and d.libraryID = u.value ->> 0)
group by itemID
order by max(activity) desc, key
limit :limit
