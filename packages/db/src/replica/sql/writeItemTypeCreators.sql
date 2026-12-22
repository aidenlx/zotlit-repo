insert into itemTypeCreatorTypes (itemTypeID, creatorTypeID, primaryField)
select :itemTypeID, value ->> 0, value ->> 1 from json_each(:rows)
