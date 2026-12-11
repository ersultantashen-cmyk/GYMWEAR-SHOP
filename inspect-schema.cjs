const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync('./data/gymwear.sqlite3');

const tables = db.prepare(`
  SELECT name, sql
  FROM sqlite_master
  WHERE type = 'table'
    AND name NOT LIKE 'sqlite_%'
  ORDER BY name
`).all();

for (const table of tables) {
  console.log('\n--- ' + table.name + ' ---');
  console.log(table.sql);
}

db.close();
