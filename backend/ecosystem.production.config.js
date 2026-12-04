module.exports = {
  apps: [
    {
      name: 'huiyi-backend',
      cwd: __dirname,
      script: 'app.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '500M',
      env: { APP_ENV: 'production', NODE_ENV: 'production' },
      time: true
    }
  ]
};
