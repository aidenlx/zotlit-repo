-- @nullable notesAccess
insert into replicaSyncLibraries (libraryType, remoteID, state, sinceVersion, notesAccess, lastSync)
values (:type, :id, 'idle', :version, :notesAccess, :lastSync)
on conflict (libraryType, remoteID) do update set state = 'idle', sinceVersion = excluded.sinceVersion,
  targetVersion = null, notesAccess = coalesce(excluded.notesAccess, notesAccess), targetNotesAccess = null,
  lastSync = excluded.lastSync
