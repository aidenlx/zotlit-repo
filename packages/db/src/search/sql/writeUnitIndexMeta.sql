insert or replace into unitIndexMeta (key, value)
select key, value from json_each(:values)
