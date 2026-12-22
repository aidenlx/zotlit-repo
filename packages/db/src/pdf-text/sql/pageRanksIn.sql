-- The + keeps one FTS5 query for all the files: bm25 counts the rows of each phrase again for each query.
select i.rowid as pageID, bm25(pageIndex) as rank from pageIndex as i
where i.pageIndex match :match and +i.rowid in (
  select u.pageID from pdfFile as f cross join pageUnit as u on u.textID = f.textID
  where f.sourceID = :sourceID and f.itemID in (select value from json_each(:itemIDs)))
order by rank limit :limit
