select itemID from (
  select n.itemID, row_number() over (
      partition by r.key, n.type, ifnull(n.text, ''), ifnull(n.comment, ''), n.position
      order by j.key) as place
  from json_each(:rows) as r
  cross join json_each(r.value) as j
  cross join itemAnnotations as n on n.itemID = j.value)
where place > 1
