select f.itemID, f.key, f.size, f.modifiedMs,
  t.textID, t.md5, t.pageCount, t.textPages, t.rules < :rules as unindexed
from pdfFile as f
cross join pdfText as t on t.textID = f.textID
where f.sourceID = :sourceID and f.itemID = :itemID and t.version = :version and t.rules <= :rules
