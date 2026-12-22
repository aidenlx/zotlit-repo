select 1 as present from replicaPending
where libraryID = :libraryID and objectType = 'item' and key in (select value from json_each(:keys))
union all
select 1 from replicaSkipped where libraryID = :libraryID and key in (select value from json_each(:keys))
limit 1
