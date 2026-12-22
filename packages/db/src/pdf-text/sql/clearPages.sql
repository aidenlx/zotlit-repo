delete from pageUnit where pageID in (
  select pageID from pageUnit where textID = :textID and rules < :below limit :limit)
returning pageID
