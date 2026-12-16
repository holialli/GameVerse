const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');

process.env.JWT_ACCESS_SECRET = 'test-secret';
process.env.PASSWORD_RATE_LIMIT_MAX = '100';
process.env.AUTH_RATE_LIMIT_MAX = '100';

jest.mock('../models/User', () => ({ findOne: jest.fn(), findById: jest.fn(), create: jest.fn() }));
jest.mock('../models/UserGame', () => ({ find: jest.fn(async () => []) }));
jest.mock('../models/Event', () => ({ countDocuments: jest.fn(async () => 0) }));
jest.mock('../utils/notify', () => jest.fn());
jest.mock('../services/emailService', () => ({
  sendWelcomeEmail: jest.fn().mockResolvedValue(true),
  sendPasswordResetEmail: jest.fn(),
}));
jest.mock('../utils/redisClient', () => {
  const store = new Map();
  const sets = new Map();
  return {
    get: jest.fn(async (key) => (store.has(key) ? store.get(key) : null)),
    set: jest.fn(async (key, value) => { store.set(key, value); return 'OK'; }),
    del: jest.fn(async (...keys) => { keys.forEach((k) => { store.delete(k); sets.delete(k); }); }),
    sadd: jest.fn(async (key, member) => {
      if (!sets.has(key)) sets.set(key, new Set());
      sets.get(key).add(member);
    }),
    srem: jest.fn(async (key, member) => { sets.get(key)?.delete(member); }),
    smembers: jest.fn(async (key) => Array.from(sets.get(key) || [])),
  };
});

const User = require('../models/User');
const { sendPasswordResetEmail } = require('../services/emailService');
const authRoutes = require('../routes/authRoutes');
const userController = require('../controllers/userController');

const PASSWORD = 'Sup3r-secret!';

const makeUser = async (overrides = {}) => {
  const data = {
    _id: 'u1', id: 'u1', role: 'user', name: 'Victim', username: 'victim',
    email: 'victim@example.com', xp: 0, level: 1, badges: [], isPrivate: false,
    resetToken: 'stored-hash', newsletterUnsubscribeToken: 'unsub', ...overrides,
  };
  const user = {
    ...data,
    password: await bcrypt.hash(PASSWORD, 4),
    matchPassword(candidate) { return bcrypt.compare(candidate, this.password); },
    async save() {
      if (!this.password.startsWith('$2')) this.password = await bcrypt.hash(this.password, 4);
    },
    toObject() {
      return Object.fromEntries(Object.entries(this).filter(([, v]) => typeof v !== 'function'));
    },
  };
  return user;
};

// A Mongoose-like query: awaitable, and .select() returns the same document.
const query = (doc) => ({ select: () => Promise.resolve(doc), then: (ok, no) => Promise.resolve(doc).then(ok, no) });

let app;
let victim;

beforeEach(async () => {
  jest.clearAllMocks();
  sendPasswordResetEmail.mockResolvedValue(true);
  victim = await makeUser();
  User.findOne.mockImplementation((filter) => {
    if (filter.email) return query(filter.email === victim.email ? victim : null);
    if (filter.resetToken) return query(filter.resetToken === victim.resetToken ? victim : null);
    return query(null);
  });
  User.findById.mockImplementation(() => query(victim));
  app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/auth', authRoutes);
});

const login = () => request(app).post('/api/auth/login').send({ email: victim.email, password: PASSWORD });
const refresh = (refreshToken) => request(app).post('/api/auth/refresh').send({ refreshToken });

describe('forgot password', () => {
  const forgot = (email) => request(app).post('/api/auth/forgot-password').send({ email });

  it.each([
    ['a list of addresses', ['attacker@example.com', 'victim@example.com']],
    ['a query operator', { $ne: null }],
  ])('rejects %s without looking anyone up', async (_label, email) => {
    const res = await forgot(email);
    expect(res.status).toBe(400);
    expect(User.findOne).not.toHaveBeenCalled();
    expect(sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it('answers the same for known and unknown addresses', async () => {
    const unknown = await forgot('nobody@example.com');
    const known = await forgot('VICTIM@example.com');
    expect(unknown.status).toBe(200);
    expect(known.status).toBe(200);
    expect(known.body).toEqual(unknown.body);
    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1);
    expect(sendPasswordResetEmail.mock.calls[0][0]).toBe('victim@example.com');
  });

  it('does not reveal a mail failure', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    sendPasswordResetEmail.mockRejectedValue(new Error('smtp down'));
    const res = await forgot(victim.email);
    expect(res.status).toBe(200);
    console.error.mockRestore();
  });
});

describe('sessions', () => {
  it('are revoked by a password reset', async () => {
    const first = (await login()).body.refreshToken;
    const second = (await login()).body.refreshToken;
    victim.resetToken = require('crypto').createHash('sha256').update('link-token').digest('hex');

    const res = await request(app).post('/api/auth/reset-password')
      .send({ token: 'link-token', newPassword: 'N3w-password!', confirmPassword: 'N3w-password!' });

    expect(res.status).toBe(200);
    expect((await refresh(first)).status).toBe(403);
    expect((await refresh(second)).status).toBe(403);
  });

  it('are revoked by logout', async () => {
    const token = (await login()).body.refreshToken;
    expect((await request(app).post('/api/auth/logout').send({ refreshToken: token })).status).toBe(200);
    expect((await refresh(token)).status).toBe(403);
  });

  it('are replaced when the password is changed', async () => {
    const old = (await login()).body.refreshToken;
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn(), cookie: jest.fn() };

    await userController.changePassword({
      params: { id: 'me' }, user: { id: 'u1' },
      body: { oldPassword: PASSWORD, newPassword: 'N3w-password!', confirmPassword: 'N3w-password!' },
    }, res);

    const fresh = res.json.mock.calls[0][0].refreshToken;
    expect((await refresh(old)).status).toBe(403);
    expect((await refresh(fresh)).status).toBe(200);
  });
});

describe('profile data', () => {
  const view = async (viewer) => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    User.findOne.mockImplementation(() => query(victim));
    await userController.getUserProfile({ params: { id: 'victim' }, user: viewer }, res);
    return res.json.mock.calls[0][0];
  };

  it('hides private fields from other users', async () => {
    const body = await view({ id: 'someone-else', role: 'user' });
    expect(body.username).toBe('victim');
    ['email', 'password', 'resetToken', 'newsletterUnsubscribeToken'].forEach((field) => {
      expect(body).not.toHaveProperty(field);
    });
  });

  it('gives the owner their email but never credentials or tokens', async () => {
    const body = await view({ id: 'u1', role: 'user' });
    expect(body.email).toBe('victim@example.com');
    ['password', 'resetToken', 'newsletterUnsubscribeToken'].forEach((field) => {
      expect(body).not.toHaveProperty(field);
    });
  });
});
