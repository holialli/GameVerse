// Sliding-window limit per key, held in memory (the API runs as one instance).
const createMessageLimiter = ({ limit, windowMs, now = Date.now }) => {
  const hits = new Map();

  return (key) => {
    const time = now();
    const recent = (hits.get(key) || []).filter((at) => time - at < windowMs);
    const allowed = recent.length < limit;
    if (allowed) recent.push(time);
    hits.set(key, recent);
    return allowed;
  };
};

module.exports = { createMessageLimiter };
