'use strict';

exports.getDatabaseName = async pool => {
  const {rows} = await pool.query('SELECT current_database() AS database_name');
  return rows[0].database_name;
};
