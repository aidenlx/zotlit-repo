select f.itemID, f.key, f.textID, t.md5, t.pageCount, t.textPages
from pdfFile as f cross join pdfText as t on t.textID = f.textID
where f.sourceID = :sourceID and t.version = :version and t.textPages > 0
