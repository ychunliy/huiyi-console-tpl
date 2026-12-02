// Load all backend settings before controllers and authentication read them.
// Existing process variables (including PM2 settings) retain precedence.
const { existsSync } = require('node:fs');
const path = require('node:path');
const file = path.join(__dirname, '..', '.env');
if (existsSync(file)) process.loadEnvFile(file);
