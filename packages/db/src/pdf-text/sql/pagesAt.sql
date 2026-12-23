select ifnull(cast(p.key as integer), 0) as place, f.textID, u.pageIndex, u.printed, u.fallback, u.lines, t.pageCount,
  n.printed as nextPrinted, n.fallback as nextFallback, n.lines as nextLines
from json_each(:pages) as p
cross join pdfFile as f on f.sourceID = :sourceID and f.itemID = p.value ->> 0
cross join pdfText as t on t.textID = f.textID and t.version = :version
cross join pageUnit as u on u.textID = f.textID and u.pageIndex = p.value ->> 1
left join pageUnit as n on n.textID = f.textID and n.pageIndex = u.pageIndex + 1
