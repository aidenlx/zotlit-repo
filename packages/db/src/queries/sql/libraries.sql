-- `clientVersion` is a column of Zotero 10. On Zotero 9 the name in the subquery
-- resolves to the null of the first source.
-- @type type: LibraryType
select l.libraryID, l.type, l.version, l.editable,
  (select clientVersion from libraries where libraryID = l.libraryID) as clientVersion,
  g.groupID, g.name
from (select null as clientVersion)
cross join libraries as l
left join groups as g on g.libraryID = l.libraryID
where l.type in ('user', 'group')
order by l.libraryID
