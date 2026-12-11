'use strict';
const { Pool, types } = require('pg');
const { AsyncLocalStorage } = require('node:async_hooks');
// PostgreSQL returns BIGINT and NUMERIC as strings by default. The shop uses
// integer KZT and small demo counts, so preserve the existing numeric JSON API.
types.setTypeParser(20, Number);
types.setTypeParser(1700, Number);
const pool = new Pool({
  host: process.env.PGHOST || '127.0.0.1',
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE || 'gymwear',
  user: process.env.PGUSER || 'postgres',
  password: process.env.PGPASSWORD || 'postgres',
  ...(process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {}),
  max: 10,
  connectionTimeoutMillis: 5000
});
pool.on('error', e => console.error('PostgreSQL idle connection:', e.message));
const context = new AsyncLocalStorage();
// All existing parameterized queries use ? placeholders; translate them to $1, $2, ... .
// The SQL strings in this project contain no literal question marks.
function parameterize(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => '$' + (++i));
}
async function query(sql, ...params) {
  const client = context.getStore() || pool;
  return client.query(parameterize(sql), params);
}
async function all(sql, ...params) { return (await query(sql, ...params)).rows; }
async function one(sql, ...params) { return (await all(sql, ...params))[0]; }
async function run(sql, ...params) {
  const result = await query(sql, ...params);
  return { changes: result.rowCount, lastInsertRowid: result.rows[0]?.id };
}
// All statements in a transaction use the same connection. An advisory lock
// serializes shop transactions (as BEGIN IMMEDIATE did in the old edition).
async function transaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(76201842)');
    const result = await context.run(client, fn);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}
module.exports = { pool, query, all, one, run, transaction, parameterize };
