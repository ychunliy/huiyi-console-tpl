const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function filesIn(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isSymbolicLink()) throw new Error(`Symlink is not supported: ${entry.name}`);
    const relative = prefix + entry.name;
    if (entry.isDirectory()) return filesIn(path.join(directory, entry.name), relative + '/');
    if (!entry.isFile()) throw new Error(`Unsupported entry: ${relative}`);
    return [relative];
  }).sort();
}

function safeDirectory(root, relative) {
  if (!relative || relative.includes('\\') || relative.split('/').some((p) => !p || p === '.' || p === '..')) {
    throw new Error(`Invalid relative path: ${relative}`);
  }
  let current = root;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) {
      throw new Error(`Symlink is not supported: ${current}`);
    }
  }
  return current;
}

function copyPages(source, destination, names) {
  // Keep old hashed assets available to pages that were already open.
  for (const name of names.filter((name) => name !== 'index.html')) {
    const output = safeDirectory(destination, name);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.copyFileSync(path.join(source, name), output);
  }
  // Switch the entry only after all files are available.
  const temporary = path.join(destination, `.index-${crypto.randomUUID()}.tmp`);
  try {
    fs.copyFileSync(path.join(source, 'index.html'), temporary);
    fs.renameSync(temporary, path.join(destination, 'index.html'));
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function release({ root, packageDir, rollback = false }) {
  root = fs.realpathSync(root);
  const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, 'manifest.json'), 'utf8'));
  if (!['dist', 'frontend/dist'].includes(manifest.target)) throw new Error('Invalid frontend target');
  const destination = safeDirectory(root, manifest.target);
  if (!fs.existsSync(path.join(destination, 'index.html'))) {
    throw new Error(`Existing production frontend not found: ${destination}`);
  }
  const backupRoot = safeDirectory(root, 'deploy-backups');
  const latest = path.join(backupRoot, 'frontend-i18n-latest.json');
  if (rollback) {
    const previous = JSON.parse(fs.readFileSync(latest, 'utf8'));
    if (previous.project !== manifest.project || previous.target !== manifest.target) {
      throw new Error('Backup belongs to a different project');
    }
    const source = safeDirectory(backupRoot, previous.directory + '/dist');
    copyPages(source, destination, filesIn(source));
    return { status: 'ROLLBACK_OK', project: manifest.project, backup: source };
  }
  const source = safeDirectory(packageDir, manifest.target);
  const names = Object.keys(manifest.files).sort();
  if (!names.includes('index.html') || JSON.stringify(filesIn(source)) !== JSON.stringify(names)) {
    throw new Error('Package file list does not match manifest');
  }
  for (const name of names) {
    const input = safeDirectory(source, name);
    safeDirectory(destination, name);
    const digest = crypto.createHash('sha256').update(fs.readFileSync(input)).digest('hex');
    if (digest !== manifest.files[name]) throw new Error(`Checksum mismatch: ${name}`);
  }
  const directory = `frontend-i18n-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}`;
  const backup = path.join(backupRoot, directory, 'dist');
  fs.mkdirSync(backup, { recursive: true });
  fs.cpSync(destination, backup, { recursive: true, errorOnExist: true, force: false });
  fs.writeFileSync(latest, JSON.stringify({
    project: manifest.project, target: manifest.target, directory, release: manifest.createdAt,
  }, null, 2) + '\n');
  try {
    copyPages(source, destination, names);
    for (const name of names) {
      const digest = crypto.createHash('sha256').update(fs.readFileSync(path.join(destination, name))).digest('hex');
      if (digest !== manifest.files[name]) throw new Error(`Installed checksum mismatch: ${name}`);
    }
  } catch (error) {
    try {
      copyPages(backup, destination, filesIn(backup));
    } catch (restoreError) {
      throw new Error(`${error.message}; restore failed: ${restoreError.message}; backup: ${backup}`);
    }
    throw new Error(`${error.message}; previous frontend restored; backup: ${backup}`);
  }
  return { status: 'RELEASE_OK', project: manifest.project, files: names.length, backup };
}

if (require.main === module) {
  try {
    const packageDir = __dirname;
    const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, 'manifest.json'), 'utf8'));
    const root = fs.realpathSync(process.cwd());
    if (root !== manifest.productionRoot) {
      throw new Error(`Run from ${manifest.productionRoot}; current directory: ${root}`);
    }
    if (process.argv.slice(2).some((argument) => argument !== '--rollback')) throw new Error('Unknown argument');
    console.log(JSON.stringify(release({ root, packageDir, rollback: process.argv.includes('--rollback') }), null, 2));
  } catch (error) {
    console.error(`RELEASE_FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { release, filesIn };
