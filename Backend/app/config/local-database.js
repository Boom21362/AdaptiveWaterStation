'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {PGlite} = require('@electric-sql/pglite');

async function createLocalDatabase() {
  const db = new PGlite();
  try {
    for (const name of ['schema.sql', '003-admin-auth.sql', '005-sensor-event-history.sql',
      '006-sensor-channel.sql', '007-bottle-mail.sql', '008-retire-tank.sql']) {
      const migration = await fs.readFile(path.join(__dirname, '../../database', name), 'utf8');
      // PGlite uses a disposable database and does not interpret psql directives.
      const sql = migration
        .replace(/^\\set[^\r\n]*\r?\n/m, '')
        .replace(/    IF current_database\(\) <> 'embedded' THEN[\s\S]*?    END IF;\r?\n/, '');
      await db.exec(sql);
    }
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

function createLocalPool(db) {
  let pending = Promise.resolve();
  const query = db.query.bind(db);
  async function connect() {
    const previous = pending;
    let release;
    pending = new Promise(resolve => { release = resolve; });
    await previous;
    return {query, release};
  }

  return {
    connect,
    async query(...args) {
      const client = await connect();
      try {
        return await client.query(...args);
      } finally {
        client.release();
      }
    },
    async end() {
      await pending;
      await db.close();
    },
  };
}
module.exports = {createLocalDatabase, createLocalPool};
