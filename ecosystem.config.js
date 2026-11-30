// PM2: pm2 start ecosystem.config.js && pm2 save
module.exports = {
  apps: [{
    name: 'vicecraft-bot',
    script: 'index.js',
    // Node 24+ is required by bedrock-protocol and nethernet. Point this at the
    // Node 24 binary on the server if the default node is older (spec 9).
    interpreter: process.env.VICECRAFT_NODE || 'node',
    max_memory_restart: '400M',
    restart_delay: 10000,
    exp_backoff_restart_delay: 5000,
    env: { NODE_ENV: 'production' },
  }],
}
