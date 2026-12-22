-- @type libraryType: LibraryType
select libraryType, remoteID from replicaSyncLibraries as l
where state <> 'complete' or not exists (
    select 1 from json_each(:listed) as j where j.value ->> 0 = l.libraryType and j.value ->> 1 = l.remoteID)
union
select 'group', g.groupID from groups as g
where not exists (
    select 1 from json_each(:listed) as j where j.value ->> 0 = 'group' and j.value ->> 1 = g.groupID)
  or not exists (
    select 1 from replicaSyncLibraries as l
    where l.libraryType = 'group' and l.remoteID = g.groupID and l.state = 'complete')
