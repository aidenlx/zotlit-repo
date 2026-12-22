delete from replicaPending
where libraryID = :libraryID and objectType = :objectType and key in (select value from json_each(:keys))
returning key
