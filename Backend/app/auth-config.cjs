'use strict';
const nodemailer = require('nodemailer');

module.exports = function authConfig(env) {
  const {JWT_SECRET, OTP_SECRET, BRIDGE_API_KEY, EMAIL_USER, EMAIL_PASS, EMAIL_FROM} = env;
  const secrets = [JWT_SECRET, OTP_SECRET, BRIDGE_API_KEY];
  if (secrets.some(secret => !/^[A-Za-z0-9_-]{43,128}$/.test(secret || '')) || new Set(secrets).size !== 3) {
    throw new Error('Configure three distinct random JWT_SECRET, OTP_SECRET and BRIDGE_API_KEY values');
  }
  if (!EMAIL_USER || !EMAIL_PASS || EMAIL_FROM?.toLowerCase() !== EMAIL_USER.toLowerCase()) {
    throw new Error('Configure EMAIL_USER, EMAIL_PASS and matching EMAIL_FROM');
  }
  const transport = nodemailer.createTransport({
    host: 'smtp.gmail.com', port: 465, secure: true, disableFileAccess: true, disableUrlAccess: true,
    connectionTimeout: 3000, greetingTimeout: 3000, socketTimeout: 4000,
    auth: {user: EMAIL_USER, pass: EMAIL_PASS}
  });
  return {
    jwtSecret: JWT_SECRET, otpSecret: OTP_SECRET, bridgeKey: BRIDGE_API_KEY,
    sendMail: (to, subject, message) => transport.sendMail({from: EMAIL_FROM, to, subject, text: message})
  };
};
