insert into replicaPending (libraryID, objectType, key, parentKey, json)
select :libraryID, 'item', value ->> 0, value ->> 1, value ->> 2 from json_each(:rows)
