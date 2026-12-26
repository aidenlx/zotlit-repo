-- @nullable userID
select i.itemID, i.key, l.type as libraryType, iif(l.type = 'group', g.groupID, :userID) as libraryID
from json_each(:pdfs) as j
cross join items as i on i.itemID = j.value ->> '$.itemID' and i.key = j.value ->> '$.key'
cross join itemAttachments as a on a.itemID = i.itemID
cross join libraries as l on l.libraryID = i.libraryID
left join groups as g on g.libraryID = l.libraryID
where l.type in ('user', 'group') and a.parentItemID is not null
  and not exists (select 1 from deletedItems as d where d.itemID in (a.itemID, a.parentItemID))
order by i.dateAdded desc, i.itemID desc
