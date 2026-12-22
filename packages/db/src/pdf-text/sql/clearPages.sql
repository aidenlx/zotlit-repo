delete from pageUnit where pageID in (
  select pageID from pageUnit where textID = :textID limit :limit)
returning pageID
