module.exports = {
  apps: [
    {
      name: 'huiyi-backend-test',
      cwd: __dirname,
      script: 'app.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '400M',
      env: { APP_ENV: 'staging', NODE_ENV: 'production' },
      time: true
    }
  ]
};
