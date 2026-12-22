select count(*) as rows
from items as i
where +i.libraryID = :libraryID
  and i.itemID > :afterItemID and i.itemID <= :throughItemID
