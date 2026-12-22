insert or ignore into relationPredicates (predicate) select value ->> 1 from json_each(:rows)
