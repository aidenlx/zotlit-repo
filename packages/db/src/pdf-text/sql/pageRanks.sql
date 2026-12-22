select rowid as pageID, bm25(pageIndex) as rank from pageIndex
where pageIndex match :match order by rank limit :limit
