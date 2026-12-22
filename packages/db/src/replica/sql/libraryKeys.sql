select 1 as present from items where libraryID = :libraryID
union all
select 1 from collections where libraryID = :libraryID
union all
select 1 from replicaPending where libraryID = :libraryID
union all
select 1 from replicaSkipped where libraryID = :libraryID
limit 1
