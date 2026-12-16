const { createMessageLimiter } = require('../utils/messageLimiter');

it('limits each user separately and recovers after the window', () => {
  let time = 0;
  const allow = createMessageLimiter({ limit: 2, windowMs: 1000, now: () => time });

  expect([allow('a'), allow('a'), allow('a')]).toEqual([true, true, false]);
  expect(allow('b')).toBe(true);
  time = 1001;
  expect(allow('a')).toBe(true);
});
