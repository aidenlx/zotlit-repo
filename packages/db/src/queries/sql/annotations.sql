-- `clientVersion` is a column of Zotero 10. On Zotero 9 the name in the subquery
-- resolves to the null of the first source.
-- @type type: AnnotationType
-- @type tags.type: TagType
-- @nullable libraryID
select
  a.itemID, i.key, i.libraryID, i.dateAdded, i.dateModified,
  (select groupID from groups where libraryID = i.libraryID) as groupID,
  coalesce((select clientVersion from items where itemID = a.itemID), 0) as version,
  i.version as syncedVersion,
  a.type, a.text, a.comment, a.color, a.pageLabel, a.sortIndex, a.position,
  a.authorName, a.isExternal,
  g.createdByUserID, a.parentItemID, p.key as parentKey,
  (select json_group_array(json_object('name', t.name, 'type', it.type))
    from itemTags as it join tags as t on t.tagID = it.tagID
    where it.itemID = a.itemID) as tags
from (select null as clientVersion)
cross join itemAnnotations as a
join items as i on i.itemID = a.itemID
join items as p on p.itemID = a.parentItemID
left join groupItems as g on g.itemID = a.itemID
where a.itemID in (
    select itemID from itemAnnotations
    where parentItemID in (select value from json_each(:parentItemIDs))
    union all
    select itemID from items
    where libraryID = :libraryID and key in (select value from json_each(:keys)))
  and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)
order by a.sortIndex
