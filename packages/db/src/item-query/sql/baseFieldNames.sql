select m.itemTypeID, m.fieldID, f.fieldName as baseFieldName
from baseFieldMappingsCombined as m
join fieldsCombined as f on f.fieldID = m.baseFieldID
