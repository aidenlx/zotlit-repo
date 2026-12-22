delete from pageIndex where rowid in (select pageID from pageUnit where textID = :textID)
