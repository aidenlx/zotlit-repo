select d.itemID, d.libraryID, d.key, d.activity
from json_each(:keys) as j
cross join itemIndexItems as d on d.key = j.value ->> 1 and d.libraryID = j.value ->> 0
