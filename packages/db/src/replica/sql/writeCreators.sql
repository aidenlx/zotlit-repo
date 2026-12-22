insert into creators (creatorID, firstName, lastName, fieldMode)
select value ->> 6, value ->> 1, value ->> 2, value ->> 3 from json_each(:rows)
