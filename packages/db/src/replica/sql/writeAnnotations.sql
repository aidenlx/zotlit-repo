insert into itemAnnotations (itemID, parentItemID, type, authorName, text, comment, color, pageLabel, sortIndex, position, isExternal)
select j.value ->> 0, (select p.itemID from items as p where p.libraryID = :libraryID and p.key = j.value ->> 1),
  j.value ->> 2, j.value ->> 3, j.value ->> 4, j.value ->> 5, j.value ->> 6, j.value ->> 7, j.value ->> 8, j.value ->> 9, 0
from json_each(:rows) as j
