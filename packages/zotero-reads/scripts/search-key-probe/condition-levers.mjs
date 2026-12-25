import { DatabaseSync } from "node:sqlite";

// What a condition costs when one statement answers it. Usage: node condition-levers.mjs <library.sqlite>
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
    name.padEnd(74),
    ms.map((x) => x.toFixed(0)).join(" / "),
    "ms, rows",
    rows.length,
  );
};
const papers = "items p cross join itemIndexItems d on d.itemID = p.itemID";
time(
  "-color:yellow: papers with no yellow annotation",
  "select d.itemID from itemIndexItems d where d.libraryID = 1 and d.itemID not in (select a.parentItemID from itemAnnotations n cross join itemAttachments a on a.itemID = n.parentItemID where n.color = '#ffd400' and a.parentItemID is not null)",
);
time(
  "color:yellow: papers with a yellow annotation, with the date added",
  "select p.itemID, p.dateAdded from items p where p.itemID in (select a.parentItemID from itemAnnotations n cross join itemAttachments a on a.itemID = n.parentItemID where n.color = '#ffd400') order by p.dateAdded desc limit 31",
);
time(
  "the same from the attachment: exists",
  `select d.itemID from itemIndexItems d where d.libraryID = 1 and not exists (select 1 from itemAttachments a cross join itemAnnotations n on n.parentItemID = a.itemID where a.parentItemID = d.itemID and n.color = '#ffd400') limit 31`,
);
time(
  "sort by date added, no condition: 31 of all papers",
  `select p.itemID from ${papers} order by p.dateAdded desc limit 31`,
);
time(
  "sort key and year of all papers (one statement)",
  `select p.itemID, p.dateAdded, (select v.value from itemData t join itemDataValues v using (valueID) where t.itemID = p.itemID and t.fieldID = (select fieldID from fieldsCombined where fieldName = 'date')) as date from ${papers}`,
);
print(
  db
    .prepare(
      "select name, sum(pgsize) / 1e6 as mb from dbstat where name in ('itemAnnotations', 'items', 'itemIndexItems', 'itemIndexModified', 'itemData') group by name",
    )
    .all(),
);
print(
  db
    .prepare(
      "explain query plan select a.parentItemID from itemAnnotations n cross join itemAttachments a on a.itemID = n.parentItemID where n.color = '#ffd400'",
    )
    .all()
    .map(({ detail }) => detail),
);
