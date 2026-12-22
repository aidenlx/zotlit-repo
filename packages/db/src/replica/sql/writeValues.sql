insert into itemDataValues (valueID, value)
select value ->> 3, value ->> 2 from json_each(:rows)
