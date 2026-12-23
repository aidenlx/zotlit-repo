select pageIndex, lines from pageUnit
where textID = :textID and pageIndex >= :first and pageIndex < :end
order by pageIndex
