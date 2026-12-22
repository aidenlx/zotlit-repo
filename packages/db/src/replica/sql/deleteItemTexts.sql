delete from itemIndex where rowid in (select value from json_each(:itemIDs))
