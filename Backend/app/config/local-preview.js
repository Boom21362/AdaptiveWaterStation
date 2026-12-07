'use strict';
const {randomBytes} = require('node:crypto');
const {createLocalDatabase, createLocalPool} = require('./local-database.js');
const {hashPassword} = require('../utils/password.js');

module.exports = async function createLocalPreview() {
  const db = await createLocalDatabase();
  try {
    await db.query('INSERT INTO dashboard_admin (email,password_hash) VALUES ($1,$2)', [
      'admin@example.test', await hashPassword('local-preview-only'),
    ]);
    await db.exec(`INSERT INTO dispenser(name,tank_capacity_ml) VALUES ('Local station',1000);
      INSERT INTO device(device_id,dispenser_id,role) VALUES ('local-node',1,'NODE');
      INSERT INTO dashboard_admin_station VALUES (1,1);
      UPDATE system_status SET remaining_water_ml=1000,water_updated_at=now() WHERE dispenser_id=1;`);
  } catch (error) {
    await db.close();
    throw error;
  }
  return {
    pool: createLocalPool(db),
    auth: {
      jwtSecret: randomBytes(32).toString('base64url'),
      bridgeKey: randomBytes(32).toString('base64url'),
      sendMail: async () => {},
    },
  };
};
