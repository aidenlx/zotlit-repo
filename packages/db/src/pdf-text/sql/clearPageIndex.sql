delete from pageIndex where rowid in (select value from json_each(:pageIDs))
