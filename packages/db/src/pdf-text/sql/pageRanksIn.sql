select i.rowid as pageID, bm25(pageIndex) as rank
from json_each(:spans) as s cross join pageIndex as i
where pageIndex match :match and i.rowid between s.value ->> 0 and s.value ->> 1
