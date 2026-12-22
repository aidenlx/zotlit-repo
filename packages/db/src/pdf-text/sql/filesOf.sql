select f.itemID, f.libraryID, f.key, f.size, f.modifiedMs, t.version, t.textPages
from pdfFile as f cross join pdfText as t on t.textID = f.textID
where f.sourceID = :sourceID
