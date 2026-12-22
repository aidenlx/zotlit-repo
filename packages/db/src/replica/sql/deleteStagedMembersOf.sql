-- @scan replicaBuildMembers: a build stages rows without an index, to write faster
delete from replicaBuildMembers where collectionID in (select value from json_each(:collectionIDs))
