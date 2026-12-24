select
  coalesce(sum(t.rules >= :rules), 0) as searchable,
  coalesce(sum(t.rules < :rules), 0) as unindexed
from pdfFile as f cross join pdfText as t on t.textID = f.textID
where f.sourceID = :sourceID and t.version = :version and t.textPages > 0
