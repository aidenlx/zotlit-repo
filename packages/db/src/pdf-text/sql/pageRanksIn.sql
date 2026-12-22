-- One read of the index for all the files: each new read counts the whole index again for bm25.
select i.rowid as pageID, bm25(pageIndex) as rank from pageIndex as i
where i.pageIndex match :match and +i.rowid in (
  select u.pageID from pdfFile as f cross join pageUnit as u on u.textID = f.textID
  where f.source = :source and f.itemID in (select value from json_each(:itemIDs)))
order by rank limit :limit
