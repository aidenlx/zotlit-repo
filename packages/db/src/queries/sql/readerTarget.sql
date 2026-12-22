select i.key, p.key as parentKey,
  (select groupID from groups where libraryID = i.libraryID) as groupID,
  (select json_group_array(json_object('key', n.key) order by a.sortIndex, a.itemID)
    from itemAnnotations as a
    join items as n on n.itemID = a.itemID
    where +a.parentItemID = t.itemID
      and a.itemID in (select value from json_each(:selected))
      and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)) as selected
from itemAttachments as t
join items as i on i.itemID = t.itemID
left join items as p on p.itemID = t.parentItemID
  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)
where t.itemID = :attachmentID
  and not exists (select 1 from deletedItems as d where d.itemID = t.itemID)
