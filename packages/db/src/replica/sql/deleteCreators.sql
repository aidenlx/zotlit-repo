delete from creators
where creatorID in (select creatorID from itemCreators where itemID in (select value from json_each(:itemIDs)))
