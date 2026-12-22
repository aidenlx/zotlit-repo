select d.itemID, d.libraryID, d.key, d.activity as lastActivity
from json_each(:keys) as j
join itemIndexItems as d on d.key = j.value ->> 1 and d.libraryID = j.value ->> 0
