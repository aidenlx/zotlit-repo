select ifnull(cast(p.key as integer), 0) as place, f.itemID, f.libraryID, f.key, u.pageIndex
from json_each(:pageIDs) as p cross join pageUnit as u on u.pageID = p.value
cross join pdfFile as f on f.textID = u.textID and f.sourceID = :sourceID
order by p.key, f.itemID
