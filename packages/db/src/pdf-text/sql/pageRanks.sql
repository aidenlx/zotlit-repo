-- @scan pdfText: one read gives the texts with no file in the library, and their pages take no place in the limit
select i.rowid as pageID, bm25(pageIndex) as rank from pageIndex as i
where i.pageIndex match :match and i.rowid not in (
  select u.pageID from pdfText as t cross join pageUnit as u on u.textID = t.textID
  where not exists (select 1 from pdfFile as f where f.textID = t.textID and f.sourceID = :sourceID))
order by rank limit :limit
