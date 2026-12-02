// Load all backend settings before controllers and authentication read them.
// Existing process variables (including PM2 settings) retain precedence.
const { existsSync } = require('node:fs');
const path = require('node:path');
const staging = process.env.APP_ENV === 'staging';
const file = path.join(__dirname, '..', staging ? '.env.staging' : '.env');
if (staging && !existsSync(file)) {
  throw new Error('Missing backend/.env.staging. Run npm run setup:staging in backend first.');
}
if (existsSync(file)) process.loadEnvFile(file);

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
