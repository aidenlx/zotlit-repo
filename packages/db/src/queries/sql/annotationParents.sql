select i.key, coalesce(paper.key, attachment.key) as parentKey
from items as i
join itemAnnotations as a on a.itemID = i.itemID
join itemAttachments as t on t.itemID = a.parentItemID
join items as attachment on attachment.itemID = t.itemID
left join items as paper on paper.itemID = t.parentItemID
where i.libraryID = :libraryID and i.key in (select value from json_each(:keys))
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
