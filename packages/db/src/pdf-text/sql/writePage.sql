-- @nullable printed
-- @nullable fallback
insert or ignore into pageUnit (textID, pageIndex, rules, printed, fallback, furniture)
values (:textID, :pageIndex, :rules, :printed, :fallback, :furniture)
returning pageID
