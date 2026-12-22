insert into groupItems (itemID, createdByUserID, lastModifiedByUserID)
select value ->> 0, value ->> 1, value ->> 2 from json_each(:rows)
