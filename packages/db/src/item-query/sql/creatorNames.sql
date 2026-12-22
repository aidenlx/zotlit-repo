-- @type fieldMode: CreatorFieldMode
select c.creatorID, c.firstName, c.lastName, c.fieldMode
from creators as c
where c.creatorID > :afterCreatorID and c.creatorID <= :throughCreatorID
  and (octet_length(c.firstName) <> length(c.firstName)
    or octet_length(c.lastName) <> length(c.lastName)
    or exists (select 1 from json_each(:words) as value
      where not exists (select 1 from json_each(value.value) as word
        where not (c.firstName like '%' || word.value || '%'
          or c.lastName like '%' || word.value || '%'))))
order by c.creatorID
