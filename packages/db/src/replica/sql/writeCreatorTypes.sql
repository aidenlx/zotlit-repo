insert into creatorTypes (creatorTypeID, creatorType)
select value ->> 1, value ->> 0 from json_each(:rows)
