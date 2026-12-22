select seq, list, json from replicaInbox where libraryType = :type and remoteID = :id order by seq limit 1
