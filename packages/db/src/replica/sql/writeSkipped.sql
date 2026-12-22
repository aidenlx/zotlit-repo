insert or replace into replicaSkipped (libraryID, key, version, vocabularyVersion, reason)
select :libraryID, value ->> 0, value ->> 1, :vocabularyVersion, value ->> 2 from json_each(:rows)
