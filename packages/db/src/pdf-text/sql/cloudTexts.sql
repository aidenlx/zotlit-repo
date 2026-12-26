-- @scan pdfText: counts each text
select count(*) as texts,
  coalesce(sum(textPages > 0 and (rules < :rules or textID in (
    select textID from pageUnit where tokenizer >= 0 and tokenizer < :tokenizer))), 0) as unindexed
from pdfText
