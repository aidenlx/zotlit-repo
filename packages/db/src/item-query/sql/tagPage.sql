select tagID, name from tags where tagID > :afterTagID order by tagID limit :limit
