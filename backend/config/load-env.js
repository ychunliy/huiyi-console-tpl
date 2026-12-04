// Load all backend settings before controllers and authentication read them.
// Existing process variables (including PM2 settings) retain precedence.
const { existsSync } = require('node:fs');
const path = require('node:path');
const staging = process.env.APP_ENV === 'staging';
const production = process.env.APP_ENV === 'production';
const envName = staging ? '.env.staging' : production ? '.env.production' : '.env';
const file = path.join(__dirname, '..', envName);
if ((staging || production) && !existsSync(file)) {
  throw new Error(`Missing backend/${envName}. Configure this environment before starting.`);
}
if (existsSync(file)) process.loadEnvFile(file);

if (production) {
  for (const name of ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'JWT_SECRET', 'MEDIA_SERVICE_URL', 'MEDIA_SERVICE_KEY']) {
    if (!process.env[name]?.trim()) throw new Error(`Production requires ${name}`);
  }
  if (['huiyi_test', 'console_backend_test'].includes(process.env.DB_NAME)) {
    throw new Error('Production must not use the test ERP database');
  }
  if (process.env.MEDIA_SERVICE_URL !== 'http://127.0.0.1:3005') {
    throw new Error('Production MEDIA_SERVICE_URL must point to the local production H5 service');
  }
  if (process.env.MEDIA_SERVICE_KEY.length < 32) throw new Error('Production requires MEDIA_SERVICE_KEY >= 32 characters');
}

if (staging) {
  // Fail before any controller or database module can use production defaults.
  const required = {
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: '3003',
    DB_HOST: '127.0.0.1',
    DB_NAME: 'console_backend_test',
    DB_USER: 'console_backend_test',
    MEDIA_SERVICE_URL: 'http://127.0.0.1:3002'
  };
  for (const [name, value] of Object.entries(required)) {
    if (process.env[name] !== value) throw new Error(`Invalid staging setting: ${name}`);
  }
  for (const name of ['JWT_SECRET', 'MEDIA_SERVICE_KEY']) {
    if ((process.env[name] || '').length < 32) throw new Error(`Staging requires ${name} >= 32 characters`);
  }
  if (!process.env.DB_PASSWORD) throw new Error('Staging requires a test DB_PASSWORD');
}
