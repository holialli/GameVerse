// What may leave the server from a User document.
const SECRET_FIELDS = ['password', 'resetToken', 'resetTokenExpiry', 'newsletterUnsubscribeToken'];

// Fields one user may see about another. An allowlist on purpose: a field added
// to the schema later stays private until someone adds it here.
const PUBLIC_FIELDS = [
  '_id', 'username', 'name', 'avatar', 'bio', 'role', 'level', 'xp', 'badges',
  'profileBanner', 'avatarFrame', 'customSlug', 'isPrivate', 'createdAt',
];

const toPlain = (user) => (typeof user.toObject === 'function' ? user.toObject() : { ...user });

// For the account owner (and admins): everything except credentials and tokens.
const toSafeUser = (user) => {
  if (!user) return user;
  const plain = toPlain(user);
  SECRET_FIELDS.forEach((field) => delete plain[field]);
  return plain;
};

const toPublicUser = (user) => {
  if (!user) return user;
  const plain = toPlain(user);
  return Object.fromEntries(PUBLIC_FIELDS.filter((f) => plain[f] !== undefined).map((f) => [f, plain[f]]));
};

module.exports = { toSafeUser, toPublicUser };
