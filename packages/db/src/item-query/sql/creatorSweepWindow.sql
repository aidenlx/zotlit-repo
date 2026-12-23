-- @nullable pattern
select distinct ic.itemID,
  iif(c.name like :pattern, null, c.name) as unsureName
from itemCreators as ic
cross join (
  select creatorID,
    coalesce(firstName, '') || ' ' || coalesce(lastName, '') as name
  from creators
) as c on c.creatorID = ic.creatorID
cross join items as i on i.itemID = ic.itemID
where ic.itemID > :afterItemID and ic.itemID <= :throughItemID
  and (c.name like :pattern
    or (:folded and octet_length(c.name) <> length(c.name)))
  and +i.libraryID = :libraryID
order by ic.itemID
