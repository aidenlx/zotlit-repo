insert into replicaSyncLibraries (libraryType, remoteID, state, sinceVersion, lastSync)
values (:type, :id, 'idle', 0, :lastSync)
on conflict (libraryType, remoteID) do update set lastSync = excluded.lastSync
