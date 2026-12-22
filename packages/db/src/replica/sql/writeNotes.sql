insert into itemNotes (itemID, parentItemID, note, title)
select j.value ->> 0, (select p.itemID from items as p where p.libraryID = :libraryID and p.key = j.value ->> 1),
  j.value ->> 2, j.value ->> 3
from json_each(:rows) as j
