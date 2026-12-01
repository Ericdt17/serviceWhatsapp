/**
 * PM2 — WhatsApp bot of the STAGING environment.
 *
 * It runs on the same server as the production bot but never in the same folder:
 *   production: /opt/livsight-whatsapp-core    (PM2 `whatsapp-bot-core`,    port 3099)
 *   staging:    /opt/livsight-whatsapp-staging (PM2 `whatsapp-bot-staging`, port 3100)
 *
 * Usage (from /opt/livsight-whatsapp-staging/wwebjs-bot): pm2 start ecosystem.bot-staging.config.js
 * See docs/ENVIRONMENTS.md.
 */

module.exports = {
  apps: [
    {
      name: "whatsapp-bot-staging",
      script: "src/index.js",
      instances: 1,
      exec_mode: "fork",
      env: {
        NODE_ENV: "production",
      },
      autorestart: true,
      watch: false,
      // The server is already short on memory: restart this bot before it can starve production.
      max_memory_restart: "700M",
      min_uptime: "30s",
      max_restarts: 10,
      restart_delay: 5000,
      kill_timeout: 30000,
      listen_timeout: 120000,
      error_file: "./logs/bot-staging-error.log",
      out_file: "./logs/bot-staging-out.log",
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
      env_file: ".env",
    },
  ],
};
