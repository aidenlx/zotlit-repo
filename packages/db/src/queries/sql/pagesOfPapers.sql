select a.itemID, v.value as pages from json_each(:itemIDs) as j
cross join itemAttachments as a on a.itemID = j.value
cross join itemData as d on d.itemID = a.parentItemID
  and d.fieldID = (select fieldID from fieldsCombined where fieldName = 'pages')
cross join itemDataValues as v on v.valueID = d.valueID
