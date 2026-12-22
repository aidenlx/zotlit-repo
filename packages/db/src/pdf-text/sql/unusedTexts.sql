-- @scan pdfText: one read gives each text that no file has
select textID from pdfText as t
where not exists (select 1 from pdfFile as f where f.textID = t.textID)
