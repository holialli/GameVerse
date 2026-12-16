const isBasicStrongPassword = (value) => {
  const pwd = String(value || '');
  return pwd.length >= 8 && /\d/.test(pwd) && /[^A-Za-z0-9]/.test(pwd);
};

module.exports = { isBasicStrongPassword };
