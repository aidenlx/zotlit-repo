select f.itemID, f.key, f.textID, t.textPages
from json_each(:pdfIDs) as j
cross join pdfFile as f on f.sourceID = :sourceID and f.itemID = j.value
cross join pdfText as t on t.textID = f.textID and t.version = :version
