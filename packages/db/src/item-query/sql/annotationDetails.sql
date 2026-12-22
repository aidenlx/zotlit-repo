-- @type type: AnnotationType
-- @type linkMode: LinkMode
select n.itemID, n.type, n.text, n.comment, n.color, n.pageLabel, n.authorName, n.position,
  f.itemID as attachmentID, f.key, f.libraryID, a.linkMode, a.path, a.contentType,
  f.dateAdded, f.dateModified
from itemAnnotations as n
join itemAttachments as a on a.itemID = n.parentItemID
join items as f on f.itemID = a.itemID
where n.itemID in (select value from json_each(:itemIDs))
