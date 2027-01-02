-- @scan itemIndexItems: the index on activity gives the order and holds the rows of the exact count
select * from (
  select itemID, libraryID, max(activity) as activity,
    (select count(*) from itemIndexItems
      where libraryID in (select value from json_each(:libraryIDs))) as papers,
    0 as isStandalone
  from (
    select * from (
      select itemID, libraryID, key, activity
      from itemIndexItems
      where libraryID in (select value from json_each(:libraryIDs))
      order by activity desc, key
      limit :limit)
    union all
    select d.itemID, d.libraryID, d.key, cast(u.value ->> 2 as real) as activity
    from json_each(:uses) as u
    cross join itemIndexItems as d on d.key = u.value ->> 1 and d.libraryID = u.value ->> 0)
  group by itemID
  order by max(activity) desc, key
  limit :limit)
union all
select i.itemID, i.libraryID, null as activity, 0 as papers, 1 as isStandalone
from itemAttachments as a
cross join topLevelItems as i on i.itemID = a.itemID
where a.parentItemID is null
  and +i.libraryID in (select value from json_each(:libraryIDs))
