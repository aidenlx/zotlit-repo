select fieldID, fieldName from fieldsCombined
where custom = 0 and fieldName in (select value from json_each(:names))
