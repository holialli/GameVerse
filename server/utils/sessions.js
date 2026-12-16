const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const redis = require('./redisClient');

const WEEK_SECONDS = 7 * 24 * 60 * 60;

const resolveJwtSecret = () => {
  return process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET || process.env.JWT_REFRESH_SECRET || null;
};

const generateTokens = (userId, role = 'user') => {
  const jwtSecret = resolveJwtSecret();
  if (!jwtSecret) {
    throw new Error('JWT secret is required');
  }

  const accessToken = jwt.sign({ id: userId, role }, jwtSecret, {
    expiresIn: process.env.JWT_ACCESS_EXPIRE || '15m',
  });

  const refreshToken = crypto.randomBytes(40).toString('hex');
  return { accessToken, refreshToken };
};

// In production the frontend (Vercel) and API (Render) live on different
// sites, so a Strict/Lax cookie is never sent on the API calls. SameSite=None
// requires Secure. Browsers that block third-party cookies still drop these,
// which is why refresh also accepts the token from the request body.
const baseCookieOptions = () => {
  const isProduction = process.env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? 'None' : 'Lax',
  };
};

const setTokenCookies = (res, accessToken, refreshToken) => {
  res.cookie('accessToken', accessToken, { ...baseCookieOptions(), maxAge: 15 * 60 * 1000 });
  res.cookie('refreshToken', refreshToken, { ...baseCookieOptions(), maxAge: WEEK_SECONDS * 1000 });
};

const clearTokenCookies = (res) => {
  res.clearCookie('accessToken', baseCookieOptions());
  res.clearCookie('refreshToken', baseCookieOptions());
};

// Reverse lookup: the opaque refresh token itself is the Redis key, mapping
// to the userId it belongs to. The per-user set is what lets every session of
// an account be revoked at once.
const storeRefreshToken = async (userId, refreshToken) => {
  if (!redis) return;
  await redis.set(`refresh_token:${refreshToken}`, String(userId), 'EX', WEEK_SECONDS);
  await redis.sadd(`user_refresh_tokens:${userId}`, refreshToken);
};

const revokeSession = async (refreshToken) => {
  if (!redis) return;
  const userId = await redis.get(`refresh_token:${refreshToken}`);
  await redis.del(`refresh_token:${refreshToken}`);
  if (userId) await redis.srem(`user_refresh_tokens:${userId}`, refreshToken);
};

const revokeAllSessions = async (userId) => {
  if (!redis) return;
  const setKey = `user_refresh_tokens:${userId}`;
  const tokens = await redis.smembers(setKey);
  if (tokens.length) await redis.del(...tokens.map((token) => `refresh_token:${token}`));
  await redis.del(setKey);
};

module.exports = {
  resolveJwtSecret,
  generateTokens,
  setTokenCookies,
  clearTokenCookies,
  storeRefreshToken,
  revokeSession,
  revokeAllSessions,
};
