select i.key, g.groupID, p.key as paperKey
from json_each(:uses) as u
cross join libraries as l on l.type = iif(u.value ->> 1 is null, 'user', 'group')
left join groups as g on g.libraryID = l.libraryID
cross join items as i on i.libraryID = l.libraryID and i.key = u.value ->> 0
cross join itemAttachments as a on a.itemID = i.itemID
cross join items as p on p.itemID = a.parentItemID
where g.groupID is u.value ->> 1
