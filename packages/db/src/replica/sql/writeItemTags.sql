insert into itemTags (itemID, tagID, type)
select j.value ->> 0, t.tagID, j.value ->> 2 from json_each(:rows) as j
join tags as t on t.name = j.value ->> 1
