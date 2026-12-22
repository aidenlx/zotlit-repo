insert into itemRelations (itemID, predicateID, object)
select j.value ->> 0, p.predicateID, j.value ->> 2 from json_each(:rows) as j
join relationPredicates as p on p.predicate = j.value ->> 1
