insert into itemCreators (itemID, creatorID, creatorTypeID, orderIndex)
select value ->> 0, value ->> 6, value ->> 4, value ->> 5 from json_each(:rows)
