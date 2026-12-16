const crypto = require('crypto');
const User = require('../models/User');
const { sendWelcomeEmail, sendPasswordResetEmail } = require('../services/emailService');
const redis = require('../utils/redisClient');
const notify = require('../utils/notify');
const { isBasicStrongPassword } = require('../utils/passwordPolicy');
const { toSafeUser } = require('../utils/sanitizeUser');
const {
  generateTokens,
  setTokenCookies,
  clearTokenCookies,
  storeRefreshToken,
  revokeSession,
  revokeAllSessions,
} = require('../utils/sessions');

const storeRefreshTokenIfAvailable = async (userId, refreshToken) => {
  try {
    await storeRefreshToken(userId, refreshToken);
  } catch (err) {
    // Redis is optional for login/register. Do not block auth if cache is unavailable.
    console.error('[AUTH] Redis token store failed:', err.message);
  }
};

// Register user
exports.register = async (req, res) => {
  try {
    const { name, username, email, password, confirmPassword } = req.validatedBody;

    if (password !== confirmPassword) {
      return res.status(400).json({ message: 'Passwords do not match' });
    }

    if (!isBasicStrongPassword(password)) {
      return res.status(400).json({ message: 'Password must be at least 8 characters and include a number and symbol' });
    }

    // Check if user exists by email
    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.status(400).json({ message: 'Email already registered' });
    }

    // Check if username is taken
    const existingUsername = await User.findOne({ username });
    if (existingUsername) {
      return res.status(400).json({ message: 'Username already taken' });
    }

    // Create new user
    const user = await User.create({ name, username, email, password });

    // Send welcome email (async, don't wait)
    sendWelcomeEmail(email, name).catch(err => console.error('Email error:', err));
    notify({
      userId: user._id,
      type: 'welcome',
      title: 'Welcome to GameVerse!',
      message: 'Your account is ready. Start tracking games and check hardware compatibility.',
      link: '/games',
    });

    const { accessToken, refreshToken } = generateTokens(user._id, user.role);
    
    await storeRefreshTokenIfAvailable(user._id, refreshToken);

    setTokenCookies(res, accessToken, refreshToken);

    res.status(201).json({
      message: 'User registered successfully',
      accessToken,
      refreshToken,
      user: {
        id: user._id,
        name: user.name,
        username: user.username,
        email: user.email,
        role: user.role,
      },
    });
  } catch (error) {
    console.error('[AUTH] Registration error:', error.message);
    const message = process.env.NODE_ENV === 'production'
      ? 'Registration failed. Please try again later.'
      : error.message;
    res.status(500).json({ message });
  }
};

// Login user by email
exports.login = async (req, res) => {
  try {
    const { email, password } = req.validatedBody;

    // Find user by email
    const user = await User.findOne({ email }).select('+password');
    if (!user) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    // Check password
    const isPasswordMatch = await user.matchPassword(password);
    if (!isPasswordMatch) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    const { accessToken, refreshToken } = generateTokens(user._id, user.role);

    await storeRefreshTokenIfAvailable(user._id, refreshToken);

    setTokenCookies(res, accessToken, refreshToken);

    res.json({
      message: 'Login successful',
      accessToken,
      refreshToken,
      user: {
        id: user._id,
        name: user.name,
        username: user.username,
        email: user.email,
        role: user.role,
      },
    });
  } catch (error) {
    console.error('[AUTH] Login error:', error.message);
    const message = process.env.NODE_ENV === 'production'
      ? 'Login failed. Please try again later.'
      : error.message;
    res.status(500).json({ message });
  }
};

// Refresh token & Rotation logic
exports.refreshToken = async (req, res) => {
  try {
    // Cookie first; fall back to the body copy the frontend keeps in
    // localStorage, for browsers that refuse the cross-site cookie.
    const bodyToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : null;
    const oldRefreshToken = req.cookies?.refreshToken || bodyToken;

    if (!oldRefreshToken) {
      return res.status(401).json({ message: 'No refresh token provided' });
    }

    if (!redis) {
      return res.status(503).json({ message: 'Token refresh unavailable. Please login again.' });
    }

    // The token itself resolves the user (reverse lookup) - no access token
    // (and therefore no req.user) is required or expected here.
    let userId;
    try {
      userId = await redis.get(`refresh_token:${oldRefreshToken}`);
    } catch (err) {
      console.error('[AUTH] Redis token read failed:', err.message);
      return res.status(503).json({ message: 'Token refresh temporarily unavailable. Please login again.' });
    }

    if (!userId) {
      // Unknown, expired, or already-rotated token. Since the key is gone we
      // have no userId to key off of, so there is nothing to enumerate/revoke
      // here - just reject.
      return res.status(403).json({ message: 'Invalid refresh token, please login' });
    }

    // Delete old token (rotation) and drop it from the user's session set
    try {
      await redis.del(`refresh_token:${oldRefreshToken}`);
      await redis.srem(`user_refresh_tokens:${userId}`, oldRefreshToken);
    } catch (err) {
      console.error('[AUTH] Redis token delete failed:', err.message);
      return res.status(503).json({ message: 'Token refresh temporarily unavailable. Please login again.' });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(403).json({ message: 'Invalid refresh token, please login' });
    }

    // Generate new tokens
    const { accessToken, refreshToken: newRefreshToken } = generateTokens(user._id, user.role);

    try {
      await redis.set(`refresh_token:${newRefreshToken}`, String(user._id), 'EX', 7 * 24 * 60 * 60);
      await redis.sadd(`user_refresh_tokens:${user._id}`, newRefreshToken);
    } catch (err) {
      console.error('[AUTH] Redis token rotate store failed:', err.message);
      return res.status(503).json({ message: 'Token refresh temporarily unavailable. Please login again.' });
    }

    setTokenCookies(res, accessToken, newRefreshToken);

    res.json({
      message: 'Token rotated successfully',
      accessToken,
      refreshToken: newRefreshToken,
    });
  } catch (error) {
    console.error('[AUTH] Token refresh error:', error.message);
    res.status(500).json({ message: 'Failed to refresh token. Please login again.' });
  }
};

// Public metadata for Discovery Oracle landing/bootstrapping.
exports.getDiscoveryOraclePublic = async (req, res) => {
  try {
    res.json({
      feature: 'discovery-oracle',
      access: 'public',
      status: 'available',
      requiresAuthForSearch: true,
      message: 'Discovery Oracle is available. Sign in to start recommendation queries.',
    });
  } catch (error) {
    console.error('[AUTH] Discovery Oracle public error:', error.message);
    res.status(500).json({ message: 'Failed to load Discovery Oracle metadata' });
  }
};

// Get current user
exports.getCurrentUser = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    res.json(toSafeUser(user));
  } catch (error) {
    console.error('[AUTH] Get current user error:', error.message);
    const message = process.env.NODE_ENV === 'production'
      ? 'Failed to retrieve user information. Please try again later.'
      : error.message;
    res.status(500).json({ message });
  }
};

// Same answer whether or not the address has an account.
const RESET_REQUESTED = { message: 'If that account exists, a reset link has been sent.' };

// Forgot password
exports.forgotPassword = async (req, res) => {
  try {
    // Must be a single string. An array would match any account listed in it
    // and be accepted by the mailer as several recipients.
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email) {
      return res.status(400).json({ message: 'A valid email is required' });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res.json(RESET_REQUESTED);
    }

    // Generate reset token
    const resetToken = crypto.randomBytes(32).toString('hex');
    const resetTokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');

    // Set token and expiry (24 hours)
    user.resetToken = resetTokenHash;
    user.resetTokenExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await user.save({ validateBeforeSave: false });

    // Send to the stored address, never the submitted one. Not awaited, so that
    // neither timing nor a mail failure reveals whether the account exists.
    Promise.resolve(sendPasswordResetEmail(user.email, resetToken, user.name)).catch((err) => {
      console.error('[AUTH] Password reset email failed:', err.message);
    });

    return res.json(RESET_REQUESTED);
  } catch (error) {
    console.error('[AUTH] Forgot password error:', error.message);
    return res.status(500).json({ message: 'An unexpected error occurred. Please try again later.' });
  }
};

// Reset password
exports.resetPassword = async (req, res) => {
  try {
    const { token, newPassword, confirmPassword } = req.body;

    if (typeof token !== 'string' || !token) {
      return res.status(400).json({ message: 'Reset token is required' });
    }

    if (typeof newPassword !== 'string' || newPassword !== confirmPassword) {
      return res.status(400).json({ message: 'Passwords do not match' });
    }

    if (!isBasicStrongPassword(newPassword)) {
      return res.status(400).json({ message: 'Password must be at least 8 characters and include a number and symbol' });
    }

    // Hash the provided token
    const resetTokenHash = crypto.createHash('sha256').update(token).digest('hex');

    // Find user with valid reset token
    const user = await User.findOne({
      resetToken: resetTokenHash,
      resetTokenExpiry: { $gt: Date.now() },
    });

    if (!user) {
      return res.status(400).json({ message: 'Invalid or expired reset token' });
    }

    // End every existing session first: if that fails, the reset fails too and
    // the link stays usable for a retry.
    await revokeAllSessions(user._id);

    // Update password
    user.password = newPassword;
    user.resetToken = null;
    user.resetTokenExpiry = null;
    await user.save();

    res.json({ message: 'Password reset successfully' });
  } catch (error) {
    console.error('[AUTH] Reset password error:', error.message);
    const message = process.env.NODE_ENV === 'production'
      ? 'Password reset failed. Please try again later.'
      : error.message;
    res.status(500).json({ message });
  }
};

// Logout: revoke the refresh token so it cannot be used again.
exports.logout = async (req, res) => {
  clearTokenCookies(res);
  try {
    const tokens = [req.cookies?.refreshToken, req.body?.refreshToken]
      .filter((token) => typeof token === 'string' && token);
    await Promise.all([...new Set(tokens)].map(revokeSession));
    res.json({ message: 'Logged out' });
  } catch (error) {
    console.error('[AUTH] Logout error:', error.message);
    res.status(503).json({ message: 'Could not end the session on the server' });
  }
};
