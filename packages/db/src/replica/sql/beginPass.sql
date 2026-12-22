insert into replicaSyncLibraries (libraryType, remoteID, state, sinceVersion, targetVersion, targetNotesAccess)
values (:type, :id, 'downloading', :sinceVersion, :targetVersion, :notesAccess)
on conflict (libraryType, remoteID) do update set state = 'downloading', sinceVersion = excluded.sinceVersion,
  targetVersion = excluded.targetVersion, targetNotesAccess = excluded.targetNotesAccess
