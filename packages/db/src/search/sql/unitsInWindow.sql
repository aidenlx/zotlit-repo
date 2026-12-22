with f as materialized (
  select rowid as unitID, bm25(unitIndex, 2, 3, 1, 2) as rank from unitIndex
  where unitIndex match :match order by rowid desc limit :window + 1
), w as materialized (
  select unitID, rank from f order by unitID desc limit :window
), r as materialized (
  select unitID, rank from w
  where rank <= ifnull((select rank from w order by rank limit 1 offset :take - 1), rank)
), s as materialized (
  select u.kind, u.key, u.itemID, u.libraryID, r.rank
  from r cross join unitIndexUnits as u on u.unitID = r.unitID
  cross join json_each(:libraryIDs) as l on l.value = u.libraryID
  order by r.rank, u.key, l.key limit :window
)
select null as kind, null as key, null as itemID, null as attachmentID, null as parentItemID, null as libraryID,
  null as score, (select count(*) from w) as seen, (select count(*) from r) as ranked,
  (select count(*) from f) > :window as more
union all
select *, null, null, null from (
  select s.kind, s.key, s.itemID, a.itemID, p.itemID, s.libraryID, -s.rank
  from s cross join items as i on i.itemID = s.itemID and i.key = s.key and i.libraryID = s.libraryID
  left join itemAnnotations as n on s.kind = 'annotation' and n.itemID = i.itemID
  left join itemAttachments as a on a.itemID = n.parentItemID
  left join itemNotes as o on s.kind = 'note' and o.itemID = i.itemID
  cross join items as p on p.itemID = case s.kind when 'annotation' then a.parentItemID when 'note' then o.parentItemID else i.itemID end
  cross join itemTypesCombined as t on t.itemTypeID = p.itemTypeID
  where t.typeName not in ('attachment', 'note', 'annotation')
    and i.itemID not in (select itemID from deletedItems)
    and p.itemID not in (select itemID from deletedItems)
    and (s.kind <> 'annotation' or a.itemID not in (select itemID from deletedItems))
  limit :limit)
