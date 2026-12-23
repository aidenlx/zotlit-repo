-- @nullable printed
-- @nullable fallback
insert or ignore into pageUnit (textID, pageIndex, rules, printed, fallback, lines)
values (:textID, :pageIndex, :rules, :printed, :fallback, :lines)
returning pageID
