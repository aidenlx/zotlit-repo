insert into replicaSyncSettings (libraryType, remoteID, key, value)
select :type, :id, value ->> 0, value ->> 1 from json_each(:rows) where true
on conflict (libraryType, remoteID, key) do update set value = excluded.value
