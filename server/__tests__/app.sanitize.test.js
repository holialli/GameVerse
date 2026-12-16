const request = require('supertest');

// Echo the body the handler receives, to check what survives app.js middleware.
jest.mock('../controllers/authController', () => {
  const echo = (req, res) => res.json({ body: req.body });
  return {
    register: echo, login: echo, refreshToken: echo, logout: echo,
    forgotPassword: echo, resetPassword: echo,
    getDiscoveryOraclePublic: echo, getCurrentUser: echo,
  };
});

const app = require('../app');

it('strips query operators from JSON and form bodies', async () => {
  const json = await request(app).post('/api/auth/refresh').send({ filter: { $ne: null }, ok: 1 });
  expect(json.body.body).toEqual({ filter: {}, ok: 1 });

  const form = await request(app).post('/api/auth/refresh').type('form').send('filter[$ne]=x&ok=1');
  expect(form.body.body.filter).toEqual({});
});
