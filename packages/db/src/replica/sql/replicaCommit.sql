-- @type libraries.libraryType: LibraryType
select
  (select json_group_array(json_object(
      'libraryType', s.libraryType,
      'remoteID', s.remoteID,
      'state', s.state,
      'sinceVersion', s.sinceVersion,
      'targetVersion', s.targetVersion,
      'lastSync', s.lastSync,
      'committedVersion', (select l.version from libraries as l where l.libraryID = s.libraryID),
      'deferred', (select count(*) from replicaPending as o where o.libraryID = s.libraryID),
      'skipped', (select count(*) from replicaSkipped as o where o.libraryID = s.libraryID)))
    from (
      select r.*, case r.libraryType when 'user' then :userLibraryID
        else (select g.libraryID from groups as g where g.groupID = r.remoteID) end as libraryID
      from replicaSyncLibraries as r) as s) as libraries,
  (select json_group_array(json_object('groupID', groupID, 'version', version)) from groups) as groupVersions,
  (select value from replicaSyncMeta where key = 'zoteroLocale') as zoteroLocale,
  (select json_group_array(json_object('key', key, 'value', value)) from settings
    where setting = 'account' and key in ('userID', 'localUserKey', 'username')) as account
