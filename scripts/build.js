// Create React App copies every REACT_APP_* variable of the build environment into
// the public JavaScript, even ones no code reads. Only the names below may reach it,
// so a secret added to the host under that prefix is not published.
const PUBLIC = new Set([
  'REACT_APP_API_URL',
  'REACT_APP_GA_MEASUREMENT_ID',
  'REACT_APP_CLOUDFLARE_ANALYTICS_TOKEN',
  'REACT_APP_KOFI_URL',
]);

for (const name of Object.keys(process.env)) {
  if (/^REACT_APP_/i.test(name) && !PUBLIC.has(name)) {
    console.warn(`Not exposing ${name} to the frontend build`);
    delete process.env[name];
  }
}

require('react-scripts/scripts/build');
