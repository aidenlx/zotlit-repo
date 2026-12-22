select i.itemID from json_each(:keys) as j
cross join groups as g on g.groupID = j.value ->> 0
cross join items as i on i.libraryID = g.libraryID and i.key = j.value ->> 1
