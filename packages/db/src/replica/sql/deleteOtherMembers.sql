delete from collectionItems
where itemID in (select value from json_each(:itemIDs)) and (collectionID, itemID) not in (
  select c.collectionID, j.value ->> 0 from json_each(:keptMembers) as j
  cross join collections as c on c.libraryID = :libraryID and c.key = j.value ->> 1)
