update pdfText set rules = 0
where textID = :textID and not exists (select 1 from pdfFile as f where f.textID = :textID)
returning textID
