'use strict';

const {hashPassword} = require('../utils/password.js');

if (process.stdin.isTTY) {
  console.error('Pass the password through stdin from a hidden prompt. See Backend/ADMIN-AUTH.md.');
  process.exitCode = 1;
} else {
  const {readFileSync} = require('node:fs');
  hashPassword(readFileSync(0, 'utf8')).then(hash => console.log(hash)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
