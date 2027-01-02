select g.groupID
from libraries as l
left join groups as g on g.libraryID = l.libraryID
where l.type in ('user', 'group') and l.editable = 0
