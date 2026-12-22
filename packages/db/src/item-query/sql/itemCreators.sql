-- @type fieldMode: CreatorFieldMode
select ic.itemID, c.firstName, c.lastName, c.fieldMode, ct.creatorType,
  coalesce(tc.primaryField, 0) as isPrimary
from itemCreators as ic
join creators as c on c.creatorID = ic.creatorID
join creatorTypes as ct on ct.creatorTypeID = ic.creatorTypeID
join items as i on i.itemID = ic.itemID
left join itemTypeCreatorTypes as tc on tc.itemTypeID = i.itemTypeID
  and tc.creatorTypeID = ic.creatorTypeID
where ic.itemID in (select value from json_each(:itemIDs))
order by ic.itemID, ic.orderIndex
