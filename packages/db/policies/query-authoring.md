# Query authoring

- Prefer **RQB v2** (`db.query.<table>.findMany/findFirst`) → regular query builder → raw SQL. RQB v2 and Drizzle ORM v1 may post-date the model's knowledge cutoff — consult https://orm.drizzle.team/docs/rqb before writing queries.
- Design for the statements one ZoteroReads slice or operation runs: a fixed count, whatever the number of ids.
