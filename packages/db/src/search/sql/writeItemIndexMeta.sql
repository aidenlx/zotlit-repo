insert or replace into itemIndexMeta (key, value)
select key, value from json_each(:values)
