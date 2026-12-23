select t.textID, t.pageCount, t.textPages from pdfFile as f
cross join pdfText as t on t.textID = f.textID
where f.sourceID = :sourceID and f.itemID = :itemID and t.version = :version and t.rules = :rules
