const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const logger = require('../utils/logger');

let io = null;
const isDev = process.env.NODE_ENV !== 'production';

function initIO(httpServer) {
  io = new Server(httpServer, {
    cors: {
      origin: function(origin, callback) {
        if (!origin) return callback(null, true);
        const allowedOrigins = require('../config/cors').allowedOrigins();
        const isAllowed = allowedOrigins.some(allowed => origin === allowed);
        callback(null, isAllowed);
      },
      credentials: true,
    },
    transports: isDev ? ['websocket', 'polling'] : ['websocket'],
  });

  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('Authentication required'));
    try {
      const payload = jwt.verify(token, process.env.JWT_SECRET);
      if (!payload.sub || !Number.isFinite(payload.exp) || payload.exp * 1000 <= Date.now()) throw new Error('Invalid subject/expiry');
      const { pool } = require('./client');
      const { rows } = await pool.query('SELECT id FROM users WHERE id = $1 AND is_active = true', [payload.sub]);
      if (!rows.length) throw new Error('Inactive user');
      socket.userId = payload.sub;
      socket.authExpiresAt = payload.exp * 1000;
      next();
    } catch {
      next(new Error('Invalid or expired token'));
    }
  });

  io.on('connection', (socket) => {
    const room = `user:${socket.userId}`;
    socket.join(room);
    const expiry = setTimeout(() => socket.disconnect(true), Math.min(socket.authExpiresAt - Date.now(), 2147483647));
    socket.on('disconnect', () => clearTimeout(expiry));
    logger.info('Socket connected', { userId: socket.userId, socketId: socket.id });
    socket.on('disconnect', (reason) => {
      logger.debug('Socket disconnected', { userId: socket.userId, reason });
    });
  });

  logger.info('Socket.IO initialised');
  return io;
}

function getIO() {
  if (!io) throw new Error('Socket.IO not initialised');
  return io;
}

module.exports = { initIO, getIO };
