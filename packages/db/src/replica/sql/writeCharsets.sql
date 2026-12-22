insert into charsets (charsetID, charset)
select value ->> 0, value ->> 1 from json_each(:rows)
