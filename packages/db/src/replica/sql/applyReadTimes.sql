update itemAttachments set lastRead = setting.lastRead
from (
  select a.itemID, r.lastRead from json_each(:itemIDs) as j
  cross join itemAttachments as a on a.itemID = j.value
  cross join items as i on i.itemID = a.itemID
  cross join groups as g on g.libraryID = i.libraryID
  left join replicaSyncReadTimes as r on r.key = 'lastRead_g' || g.groupID || '_' || i.key
) as setting
where itemAttachments.itemID = setting.itemID
  and itemAttachments.lastRead is not setting.lastRead
returning parentItemID
