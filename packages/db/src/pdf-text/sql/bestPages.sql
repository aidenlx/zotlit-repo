-- @nullable itemIDs
-- The seam has the weight 0, so a match that is only in the seam has the rank 0. When the next page matches too, the words are from that page and this page is dropped; else they are a phrase over the page end.
with found as materialized (
  select rowid as pageID, bm25(pageIndex, 1, 0) as rank from pageIndex where pageIndex match :match),
placed as (
  select u.textID, u.pageIndex, s.rank, count(*) over (partition by u.textID) as matchingPageCount,
    row_number() over (partition by u.textID order by s.rank, u.pageIndex) as place
  from found as s cross join pageUnit as u on u.pageID = s.pageID
  where (s.rank < 0 or not exists (
      select 1 from pageUnit as n
      where n.textID = u.textID and n.pageIndex = u.pageIndex + 1 and n.pageID in (select pageID from found)))
    and (:itemIDs is null or u.textID in (
      select textID from pdfFile where sourceID = :sourceID and itemID in (select value from json_each(:itemIDs)))))
select f.itemID, f.libraryID, f.key, p.pageIndex, p.matchingPageCount
from placed as p cross join pdfFile as f on f.textID = p.textID and f.sourceID = :sourceID
where p.place <= :pagesOfFile
order by p.rank, f.itemID, p.pageIndex
