insert into fieldsCombined (fieldID, fieldName, label, fieldFormatID, custom)
select value ->> 1, value ->> 0, null, null, 0 from json_each(:rows)
