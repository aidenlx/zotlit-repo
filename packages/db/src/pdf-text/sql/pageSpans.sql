select min(u.pageID) as first, max(u.pageID) as last
from pdfFile as f cross join pageUnit as u on u.textID = f.textID
where f.source = :source and f.itemID in (select value from json_each(:itemIDs))
group by f.textID
