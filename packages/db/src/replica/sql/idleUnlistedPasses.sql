update replicaSyncLibraries set state = 'idle', targetVersion = null, targetNotesAccess = null
where state != 'idle' and not exists (
    select 1 from json_each(:listed) as j where j.value ->> 0 = libraryType and j.value ->> 1 = remoteID)
