select t.textID from json_each(:textIDs) as j cross join pdfText as t on t.textID = j.value
where not exists (select 1 from pdfFile as f where f.textID = t.textID)
