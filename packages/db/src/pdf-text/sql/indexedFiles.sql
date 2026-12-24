select f.itemID, f.textID, f.matched, f.papers, t.pageCount
from pdfFile as f cross join pdfText as t on t.textID = f.textID
where f.sourceID = :sourceID and t.version = :version and t.rules = :rules
