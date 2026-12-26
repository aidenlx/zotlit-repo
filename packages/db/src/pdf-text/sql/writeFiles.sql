insert or ignore into pdfFile (sourceID, itemID, libraryID, key, size, modifiedMs, textID)
select :sourceID, f.value ->> '$.itemID', f.value ->> '$.libraryID', f.value ->> '$.key', 0, 0, t.textID
from json_each(:files) as f cross join pdfText as t on t.md5 = f.value ->> '$.md5'
