insert or ignore into tags (name) select value ->> 1 from json_each(:rows)
