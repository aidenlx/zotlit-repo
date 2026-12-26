-- @nullable itemIDs
-- The seam has the weight 0, so a match that is only in the seam has the rank 0. When the next page matches too, the words are from that page and this page is dropped; else they are a phrase over the page end.
with matching as materialized (
  select u.textID, u.pageIndex, bm25(x.pageIndex, 1, 0) as rank
  from pageIndex as x cross join pageUnit as u indexed by pageUnitPlaces on u.pageID = x.rowid
  where x.pageIndex match :match),
placed as (
  select textID, pageIndex, rank, count(*) over (partition by textID) as matchingPageCount,
    row_number() over (partition by textID order by rank, pageIndex) as place
  from matching
  where (rank < 0 or (textID, pageIndex + 1) not in (select textID, pageIndex from matching))
    and (:itemIDs is null or textID in (
      select textID from pdfFile where sourceID = :sourceID and itemID in (select value from json_each(:itemIDs)))))
select f.itemID, f.libraryID, f.key, p.pageIndex, p.matchingPageCount
from placed as p cross join pdfFile as f on f.textID = p.textID and f.sourceID = :sourceID
where p.place <= :pagesOfFile
order by p.rank, f.itemID, p.pageIndex
