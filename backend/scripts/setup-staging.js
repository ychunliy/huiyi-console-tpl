const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { randomBytes } = require('node:crypto');
const path = require('node:path');

const file = path.join(__dirname, '..', '.env.staging');
if (existsSync(file)) {
  console.log('backend/.env.staging already exists. Existing settings were preserved.');
} else {
  const template = readFileSync(`${file}.example`, 'utf8')
    .replace(/\r\n/g, '\n')
    .replace('JWT_SECRET=\n', `JWT_SECRET=${randomBytes(32).toString('hex')}\n`);
  writeFileSync(file, template, { flag: 'wx', mode: 0o600 });
  console.log('Created backend/.env.staging. Fill in the test DB_PASSWORD and MEDIA_SERVICE_KEY.');
}
