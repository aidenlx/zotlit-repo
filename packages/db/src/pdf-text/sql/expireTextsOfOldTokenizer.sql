update pdfText set rules = 0
where textID in (select textID from pageUnit where tokenizer >= 0 and tokenizer < :tokenizer and rules > 0)
