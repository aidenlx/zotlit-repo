-- @nullable printed
-- @nullable other
insert or ignore into pageUnit (textID, pageIndex, printed, other, furniture)
values (:textID, :pageIndex, :printed, :other, :furniture)
returning pageID
