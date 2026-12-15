function redisConnection() {
  const raw = (process.env.REDIS_URL || '').trim();
  if (!raw) throw new Error('REDIS_URL must be explicitly configured');
  let u;
  try { u = new URL(raw); } catch { throw new Error('REDIS_URL is invalid'); }
  if (!['redis:', 'rediss:'].includes(u.protocol) || !u.hostname || u.search || u.hash) {
    throw new Error('REDIS_URL must be a redis or rediss URL');
  }
  const db = u.pathname.length > 1 ? Number(u.pathname.slice(1)) : 0;
  const port = Number(u.port || 6379);
  if (!Number.isInteger(db) || db < 0 || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('REDIS_URL has an invalid database or port');
  }
  return {
    host: u.hostname, port, db,
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    ...(u.protocol === 'rediss:' ? { tls: { servername: u.hostname } } : {}),
  };
}
module.exports = { redisConnection };
