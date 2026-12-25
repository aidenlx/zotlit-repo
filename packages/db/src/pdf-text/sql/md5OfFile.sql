select t.md5 from pdfFile as f cross join pdfText as t on t.textID = f.textID
where f.sourceID = :sourceID and f.itemID = :itemID and f.size = :size and f.modifiedMs = :modifiedMs
