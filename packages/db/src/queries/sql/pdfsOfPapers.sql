select a.itemID from json_each(:paperIDs) as p
cross join itemAttachments as a on a.parentItemID = p.value
where a.contentType = 'application/pdf'
