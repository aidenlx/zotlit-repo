select exists (
  select 1 from itemIndex as s
  join itemIndexItems as d on d.itemID = s.rowid
  join json_each(:libraryIDs) as l on l.value = d.libraryID
  where itemIndex match '"' || replace(:prefix, '"', '""') || '"' || '*') as found
