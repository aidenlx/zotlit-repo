select exists (
  select 1 from pdfFile as f cross join pdfText as t on t.textID = f.textID
  where f.sourceID = :sourceID and t.textPages > 0) as found
