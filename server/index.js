const app = require('./app');
const mongoose = require('mongoose');
const config = require('./config');
const { getRedisClient } = require('./utils/redis');

const connect = (url) => {
  return mongoose.connect(url, config.db.options);
};

if (require.main === module) {
  app.listen(config.port);
  connect(config.db.prod);
  mongoose.connection.on('error', console.log);

  getRedisClient();
}

module.exports = { connect };
