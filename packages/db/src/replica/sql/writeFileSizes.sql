insert into replicaFileSizes (itemID, size)
select j.value ->> 0, j.value ->> 9 from json_each(:rows) as j where j.value ->> 9 is not null
