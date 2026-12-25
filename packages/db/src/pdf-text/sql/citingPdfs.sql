select c.citedItemID, c.itemID, f.key, f.textID, t.md5, t.pageCount, c.pageIndex, c.start, c.end
from json_each(:citedItemIDs) as j
cross join pdfCitation as c on c.sourceID = :sourceID and c.citedItemID = j.value
cross join pdfFile as f on f.sourceID = c.sourceID and f.itemID = c.itemID
cross join pdfText as t on t.textID = f.textID and t.version = :version
cross join pageUnit as u on u.textID = f.textID and u.pageIndex = c.pageIndex
order by c.itemID, c.pageIndex, c.start, c.end
