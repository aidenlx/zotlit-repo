update collections set parentCollectionID = null
where libraryID = :libraryID and key in (select value from json_each(:keys))
returning key, version
