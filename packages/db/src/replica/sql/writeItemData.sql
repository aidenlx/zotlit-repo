insert into itemData (itemID, fieldID, valueID)
select value ->> 0, value ->> 1, value ->> 3 from json_each(:rows)
