export const searchStatement = (match: string): string =>
  `select d.key as key from itemIndexItems as d join itemIndex as s on s.rowid = d.itemID where itemIndex match '${match.replaceAll("'", "''")}' order by d.key`;
