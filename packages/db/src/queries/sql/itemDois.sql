-- @scan itemData: one read gives the DOIs of the whole database
select d.itemID,
  max(case f.fieldName when 'DOI' then cast(v.value as text) end) as DOI,
  max(case f.fieldName when 'extra' then cast(v.value as text) end) as extra
from fieldsCombined as f
cross join itemData as d on d.fieldID = f.fieldID
cross join itemDataValues as v on v.valueID = d.valueID
cross join items as i on i.itemID = d.itemID
where f.fieldName in ('DOI', 'extra') and (f.fieldName = 'DOI' or v.value like '%doi:%')
  and i.libraryID in (select libraryID from libraries where type in ('user', 'group'))
  and not exists (select 1 from deletedItems as x where x.itemID = d.itemID)
group by d.itemID order by d.itemID
