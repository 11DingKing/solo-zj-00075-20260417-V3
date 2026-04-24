let Redis = null;
try {
  Redis = require('ioredis');
} catch (e) {
  console.warn('ioredis not installed, caching will be disabled');
}

const config = require('../config');

let redisClient = null;
let redisAvailable = false;

const getRedisClient = () => {
  if (!Redis) {
    return null;
  }
  
  if (!redisClient) {
    try {
      const redisOptions = {
        host: config.redis.host,
        port: config.redis.port,
        retryStrategy: (times) => {
          const delay = Math.min(times * 50, 2000);
          return delay;
        },
        enableOfflineQueue: false
      };
      
      if (config.redis.password) {
        redisOptions.password = config.redis.password;
      }
      
      redisClient = new Redis(redisOptions);
      
      redisClient.on('connect', () => {
        console.log('Redis connected successfully');
        redisAvailable = true;
      });
      
      redisClient.on('error', (err) => {
        console.error('Redis connection error:', err.message);
        redisAvailable = false;
      });
      
      redisClient.on('end', () => {
        redisAvailable = false;
      });
    } catch (err) {
      console.error('Failed to create Redis client:', err.message);
      redisAvailable = false;
      return null;
    }
  }
  
  return redisClient;
};

const isRedisAvailable = () => {
  return redisAvailable && redisClient !== null;
};

const cacheCount = async (key, count, ttl = config.redis.cacheTTL) => {
  if (!isRedisAvailable()) {
    return;
  }
  
  try {
    const client = getRedisClient();
    if (client) {
      await client.setex(key, ttl, count.toString());
    }
  } catch (err) {
    console.warn('Failed to cache count:', err.message);
  }
};

const getCachedCount = async (key) => {
  if (!isRedisAvailable()) {
    return null;
  }
  
  try {
    const client = getRedisClient();
    if (client) {
      const value = await client.get(key);
      return value ? parseInt(value, 10) : null;
    }
  } catch (err) {
    console.warn('Failed to get cached count:', err.message);
  }
  
  return null;
};

const invalidateCountCache = async (pattern) => {
  if (!isRedisAvailable()) {
    return;
  }
  
  try {
    const client = getRedisClient();
    if (client) {
      const keys = await client.keys(pattern);
      if (keys.length > 0) {
        await client.del(...keys);
      }
    }
  } catch (err) {
    console.warn('Failed to invalidate cache:', err.message);
  }
};

module.exports = {
  getRedisClient,
  cacheCount,
  getCachedCount,
  invalidateCountCache
};
