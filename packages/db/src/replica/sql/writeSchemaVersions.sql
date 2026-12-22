insert into version (schema, version) select key, value from json_each(:versions)
