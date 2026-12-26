-- @nullable userID
-- Zotero has no storageHash of a linked file, or of a file that it did not sync.
select j.key as position, a.itemID, i.libraryID, i.key
from json_each(:pdfs) as j
cross join libraries as l on l.type = j.value ->> '$.library.type'
left join groups as g on g.libraryID = l.libraryID
cross join items as i on i.libraryID = l.libraryID and i.key = j.value ->> '$.key'
cross join itemAttachments as a on a.itemID = i.itemID
where iif(l.type = 'group', g.groupID, :userID) = j.value ->> '$.library.id'
  and a.contentType = 'application/pdf' and a.linkMode <> 3 and a.parentItemID is not null
  and (a.storageHash is null or a.storageHash = j.value ->> '$.md5')
  and not exists (select 1 from deletedItems as d where d.itemID in (a.itemID, a.parentItemID))
