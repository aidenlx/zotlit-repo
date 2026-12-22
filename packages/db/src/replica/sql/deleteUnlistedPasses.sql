delete from replicaSyncLibraries where (libraryType, remoteID) in (
  select libraryType, remoteID from replicaSyncLibraries as l
  where libraryType = 'group' and not exists (
    select 1 from json_each(:listed) as j where j.value ->> 0 = l.libraryType and j.value ->> 1 = l.remoteID)
    and not exists (select 1 from groups as g where g.groupID = l.remoteID))
