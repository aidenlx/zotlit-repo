select t.textID from pageUnit as u cross join pdfText as t on t.textID = u.textID and t.version = :version
where u.tokenizer >= 0 and u.tokenizer < :tokenizer limit 1
