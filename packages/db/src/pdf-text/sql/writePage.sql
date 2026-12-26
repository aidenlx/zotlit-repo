-- @nullable printed
-- @nullable fallback
insert or ignore into pageUnit (textID, pageIndex, rules, tokenizer, printed, fallback, lines)
values (:textID, :pageIndex, :rules, :tokenizer, :printed, :fallback, :lines)
returning pageID
