function allowedOrigins() {
  const values = (process.env.CORS_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
  for (const value of values) {
    const u = new URL(value);
    if (!['http:', 'https:'].includes(u.protocol) || u.origin !== value || u.username || u.password) {
      throw new Error('CORS_ORIGINS must contain exact HTTP(S) origins');
    }
  }
  if (!values.length) throw new Error('CORS_ORIGINS must be configured');
  return values;
}
module.exports = { allowedOrigins };
