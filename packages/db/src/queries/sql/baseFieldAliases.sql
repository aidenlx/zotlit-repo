select m.itemTypeID, m.fieldID, b.fieldName
from baseFieldMappingsCombined as m
join fieldsCombined as b on b.fieldID = m.baseFieldID
where b.fieldName in (select value from json_each(:names))
