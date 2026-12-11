const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync('./data/gymwear.sqlite3');

const tables = db.prepare(`
  SELECT name
  FROM sqlite_master
  WHERE type = 'table'
  ORDER BY name
`).all();

const result = tables.map(({ name }) => {
  const count = db.prepare(
    `SELECT COUNT(*) AS count FROM "${name}"`
  ).get();

  return {
    table: name,
    rows: count.count
  };
});

console.table(result);

db.close();