delete from pdfFile
where sourceID = :sourceID and (itemID, libraryID, key, textID) not in (
  select f.value ->> '$.itemID', f.value ->> '$.libraryID', f.value ->> '$.key', t.textID
  from json_each(:files) as f cross join pdfText as t on t.md5 = f.value ->> '$.md5')
