'use strict';

const {randomBytes, scrypt, timingSafeEqual} = require('node:crypto');
const {promisify} = require('node:util');

const deriveKey = promisify(scrypt);
const options = {N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024};

function validPassword(value, minimum) {
  return typeof value === 'string' && value.length >= minimum && Buffer.byteLength(value) <= 256;
}

async function hashPassword(password) {
  if (!validPassword(password, 12)) throw new Error('Password must be at least 12 characters and at most 256 UTF-8 bytes.');
  const salt = randomBytes(16);
  const hash = await deriveKey(password, salt, 64, options);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

async function passwordMatches(password, stored) {
  const [salt, hash] = stored.split(':');
  const received = await deriveKey(password, Buffer.from(salt, 'hex'), 64, options);
  return timingSafeEqual(received, Buffer.from(hash, 'hex'));
}

module.exports = {hashPassword, passwordMatches, validPassword};

if (require.main === module) {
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
}
