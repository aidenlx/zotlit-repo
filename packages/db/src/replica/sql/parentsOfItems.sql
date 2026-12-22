select n.parentItemID as id from itemNotes as n
where n.itemID in (select value from json_each(:itemIDs)) and n.parentItemID is not null
union
select a.parentItemID from itemAttachments as a
where a.itemID in (select value from json_each(:itemIDs)) and a.parentItemID is not null
union
select a.parentItemID from itemAnnotations as n
join itemAttachments as a on a.itemID = n.parentItemID
where n.itemID in (select value from json_each(:itemIDs)) and a.parentItemID is not null
