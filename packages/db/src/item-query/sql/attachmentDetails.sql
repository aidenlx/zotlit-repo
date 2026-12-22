-- @type linkMode: LinkMode
select i.itemID, i.key, i.libraryID, a.parentItemID, a.linkMode, a.path, a.contentType,
  i.dateAdded, i.dateModified, title.value as title, url.value as url
from itemAttachments as a
join items as i on i.itemID = a.itemID
left join itemData as titleData on titleData.itemID = i.itemID
  and titleData.fieldID in (select fieldID from fieldsCombined where fieldName = 'title' and custom = 0)
left join itemDataValues as title on title.valueID = titleData.valueID
left join itemData as urlData on urlData.itemID = i.itemID
  and urlData.fieldID in (select fieldID from fieldsCombined where fieldName = 'url' and custom = 0)
left join itemDataValues as url on url.valueID = urlData.valueID
where i.itemID in (select value from json_each(:itemIDs))
