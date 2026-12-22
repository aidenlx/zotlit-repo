-- @nullable printed
-- @nullable other
insert or ignore into pageUnit (textID, pageIndex, rules, printed, other, furniture)
values (:textID, :pageIndex, :rules, :printed, :other, :furniture)
returning pageID
