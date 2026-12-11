'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Client } = require('pg');

const ROOT = __dirname;

const SOURCE = path.join(ROOT, 'data', 'gymwear.sqlite3');
const SCHEMA = path.join(ROOT, 'gymwear-postgres-schema.sql');

const TABLES = [
  'users',
  'products',
  'settings',
  'promocodes',
  'inventory',
  'sessions',
  'orders',
  'order_items',
  'reviews',
  'favorites',
  'order_notifications',
  'return_requests',
  'bonus_events',
  'audit_log'
];

const ID_TABLES = [
  'users',
  'products',
  'orders',
  'order_items',
  'reviews',
  'return_requests',
  'bonus_events',
  'audit_log'
];

const IDENT = /^[a-z_][a-z_0-9]*$/;

function q(name) {
  if (!IDENT.test(name)) {
    throw new Error('Unsafe identifier: ' + name);
  }

  return '"' + name + '"';
}

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL табылмады');
  }

  if (!fs.existsSync(SOURCE)) {
    throw new Error('SQLite файлы табылмады: ' + SOURCE);
  }

  if (!fs.existsSync(SCHEMA)) {
    throw new Error('PostgreSQL SQL файлы табылмады: ' + SCHEMA);
  }

  const sqlite = new DatabaseSync(SOURCE, {
    readOnly: true
  });

  const pg = new Client({
    connectionString: process.env.DATABASE_URL
  });

  try {
    await pg.connect();

    console.log('PostgreSQL қосылды');

    await pg.query('BEGIN');

    try {
      // PostgreSQL кестелерін жасау
      const schema = fs.readFileSync(SCHEMA, 'utf8');

      await pg.query(schema);

      console.log('Кестелер дайын');

      // Бұрын көшірілген деректердің бар-жоғын тексеру
      for (const table of TABLES) {
        const result = await pg.query(
          `SELECT COUNT(*)::int AS n FROM ${q(table)}`
        );

        if (result.rows[0].n !== 0) {
          throw new Error(
            `${table} кестесінде деректер бар. Қайта көшіру тоқтатылды.`
          );
        }
      }

      let total = 0;

      // SQLite деректерін PostgreSQL-ге көшіру
      for (const table of TABLES) {
        const rows = sqlite
          .prepare(`SELECT * FROM ${q(table)}`)
          .all();

        for (const row of rows) {
          const columns = Object.keys(row);
          const values = columns.map(column => row[column]);

          const placeholders = columns
            .map((_, index) => '$' + (index + 1))
            .join(',');

          const sql = `
            INSERT INTO ${q(table)}
            (${columns.map(q).join(',')})
            VALUES (${placeholders})
          `;

          await pg.query(sql, values);
        }

        // id бағаны бар кестелердің ID санауышын жаңарту
        if (ID_TABLES.includes(table)) {
          const result = await pg.query(
            'SELECT pg_get_serial_sequence($1, $2) AS name',
            [`public.${table}`, 'id']
          );

          const sequence = result.rows[0]?.name;

          if (sequence) {
            await pg.query(
              `
              SELECT setval(
                $1::regclass,
                COALESCE(
                  (SELECT MAX(id) FROM ${q(table)}),
                  1
                ),
                (SELECT COUNT(*) > 0 FROM ${q(table)})
              )
              `,
              [sequence]
            );
          }
        }

        total += rows.length;

        console.log(`${table}: ${rows.length} rows`);
      }

      // Барлық деректер сәтті көшірілсе, сақтау
      await pg.query('COMMIT');

      console.log('');
      console.log('================================');
      console.log('MIGRATION SUCCESS!');
      console.log(`Tables: ${TABLES.length}`);
      console.log(`Total rows: ${total}`);
      console.log('================================');
      console.log('PostgreSQL деректерді қабылдады!');
      console.log('product_variants кестесі сақталды.');

    } catch (error) {
      await pg.query('ROLLBACK');
      throw error;
    }

  } finally {
    sqlite.close();
    await pg.end().catch(() => {});
  }
}

main().catch(error => {
  console.error('MIGRATION FAILED:', error.message);
  process.exitCode = 1;
});