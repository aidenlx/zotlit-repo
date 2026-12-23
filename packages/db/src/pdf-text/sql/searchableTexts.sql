select count(*) as count from pdfFile as f cross join pdfText as t on t.textID = f.textID
where f.sourceID = :sourceID and t.textPages > 0
