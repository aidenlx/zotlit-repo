insert into baseFieldMappingsCombined (itemTypeID, baseFieldID, fieldID)
select :itemTypeID, value ->> 0, value ->> 1 from json_each(:rows)
