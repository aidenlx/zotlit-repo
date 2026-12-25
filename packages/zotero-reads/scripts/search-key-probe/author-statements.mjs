import { DatabaseSync } from "node:sqlite";

// What the reads behind an author condition cost when one statement answers them. Usage: node author-statements.mjs <library.sqlite>
import { args, print } from "./script.ts";

const [library] = args("<library>");

const db = new DatabaseSync(library, { readOnly: true });
db.exec("pragma cache_size = -4096");
const time = (name, sql, ...values) => {
  const statement = db.prepare(sql);
  const ms = [];
  let rows;
  for (let i = 0; i < 4; i++) {
    const start = performance.now();
    rows = statement.all(...values);
    ms.push(performance.now() - start);
  }
  print(
    name.padEnd(80),
    ms.map((x) => x.toFixed(0)).join(" / "),
    "ms, rows",
    rows.length,
  );
};
time(
  "popup, nothing typed: the 2,000 family names with the most papers",
  "select c.lastName, count(distinct ic.itemID) as papers from itemCreators ic cross join creators c using (creatorID) group by c.lastName order by papers desc limit 2000",
);
time(
  "popup, chen typed: the names that hold the text, with their papers",
  "select c.lastName, c.firstName, ic.itemID from creators c cross join itemCreators ic on ic.creatorID = c.creatorID where c.lastName like '%chen%' or c.firstName like '%chen%'",
);
time(
  "popup, chen typed: the same, driven by the items",
  "select c.lastName, c.firstName, ic.itemID from itemCreators ic cross join creators c on c.creatorID = ic.creatorID where c.lastName like '%chen%' or c.firstName like '%chen%'",
);
time(
  "all names of all papers, as the popup reads them today, one statement",
  "select ic.itemID, c.firstName, c.lastName, c.fieldMode from itemCreators ic cross join creators c on c.creatorID = ic.creatorID",
);
print(
  db
    .prepare(
      "select count(*) as rows, count(distinct lastName) as families, count(distinct lastName || '|' || firstName) as names from creators",
    )
    .get(),
);
print(
  db
    .prepare(
      "select group_concat(name || ' ' || coalesce(sql, ''), ' ; ') as indexes from sqlite_schema where type = 'index' and tbl_name in ('itemCreators', 'creators')",
    )
    .get().indexes,
);
