select distinct c.itemID, c.citedItemID
from json_each(:pdfIDs) as j
cross join pdfCitation as c indexed by pdfCitationCiting on c.sourceID = :sourceID and c.itemID = j.value
cross join pdfFile as f on f.sourceID = c.sourceID and f.itemID = c.itemID
cross join pdfText as t on t.textID = f.textID and t.version = :version
cross join pageUnit as u on u.textID = f.textID and u.pageIndex = c.pageIndex
order by c.citedItemID
