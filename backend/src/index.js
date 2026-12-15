require('dotenv').config();
require('express-async-errors');

// Basic environment validation
function validateEnv() {
  const required = ['DATABASE_URL', 'JWT_SECRET', 'JWT_REFRESH_SECRET', 'REDIS_URL', 'ML_SERVICE_URL', 'ML_SERVICE_TOKEN', 'CORS_ORIGINS', 'STORAGE_MODE'];
  const missing = required.filter(key => !process.env[key]);
  if (missing.length > 0) {
    const msg = `Missing required environment variables: ${missing.join(', ')}`;
    if (process.env.NODE_ENV === 'test') throw new Error(msg);
    console.error(`❌ ${msg}`);
    process.exit(1);
  }
  
  // Warn about important optional vars
  const optional = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'AWS_ACCESS_KEY_ID', 'ACOUSTID_API_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'];
  const missingOptional = optional.filter(key => !process.env[key]);
  if (missingOptional.length > 0) {
    console.warn(`⚠️  Missing optional environment variables: ${missingOptional.join(', ')}`);
  }
}

validateEnv();
for (const key of ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'ML_SERVICE_TOKEN']) {
  if (process.env[key].trim().length < 32) throw new Error(key + ' must contain at least 32 characters');
}
if (new Set(['JWT_SECRET', 'JWT_REFRESH_SECRET', 'ML_SERVICE_TOKEN'].map(k => process.env[k].trim())).size !== 3) throw new Error('JWT and ML service secrets must differ');

const http = require('http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const morgan = require('morgan');

const logger = require('./utils/logger');
const { connectDB } = require('./db/client');
const { connectRedis } = require('./db/redis');
const { initIO } = require('./db/socketio');
const { initQueue } = require('./services/queue');
const { errorHandler } = require('./middleware/errorHandler');
const { notFound } = require('./middleware/notFound');
const { idempotency } = require('./middleware/idempotency');
const { globalLimiter } = require('./middleware/rateLimit');

const swaggerUi = require('swagger-ui-express');
const swaggerSpec = require('./swagger');

const passport = require('passport');
const authRoutes = require('./routes/auth');
const audioRoutes = require('./routes/audio');
const resultRoutes = require('./routes/results');
const keyRoutes = require('./routes/apiKeys');
const billingRoutes = require('./routes/billing');
const userRoutes = require('./routes/users');
const adminRoutes = require('./routes/admin');
const publicRoutes = require('./routes/public');
const libraryRoutes = require('./routes/library');

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 3000;

// Global error handlers to prevent process crashes from unhandled rejections
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at:', { 
    promise, 
    reason: reason instanceof Error ? reason.message : reason,
    stack: reason instanceof Error ? reason.stack : undefined
  });
});

process.on('uncaughtException', (err) => {
  logger.error('Uncaught Exception:', { 
    error: err.message, 
    stack: err.stack 
  });
  // In production, it's often better to let the process exit and be restarted after an uncaught exception
  if (process.env.NODE_ENV === 'production') {
    setTimeout(() => process.exit(1), 1000);
  }
});

const isDev = process.env.NODE_ENV !== 'production';

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'"],
      frameSrc: ["'none'"],
    },
  },
  crossOriginEmbedderPolicy: false,
}));
app.use(compression());

app.use(cors({
  origin: function(origin, callback) {
    if (!origin) return callback(null, true);

    const allowedOrigins = require('./config/cors').allowedOrigins();

    const isAllowed = allowedOrigins.some(allowed => origin === allowed);
    callback(null, isAllowed);
  },
  credentials: true,
}));

app.use('/api/billing/webhook', express.raw({ type: 'application/json' }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(morgan('combined', { stream: { write: msg => logger.info(msg.trim()) } }));
app.use('/api', globalLimiter);
// Global pre-authentication response replay is disabled; restore only after per-route authentication.
app.use(passport.initialize());

app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'beatzy-backend', timestamp: new Date().toISOString() });
});

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

if (isDev) {
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec, {
    customCss: '.swagger-ui .topbar { display: none }',
    customSiteTitle: 'Beatzy API Documentation',
  }));
}

app.use('/api/auth', authRoutes);
app.use('/api/audio', audioRoutes);
app.use('/api/results', resultRoutes);
app.use('/api/keys', keyRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/users', userRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/library', libraryRoutes);

app.use(notFound);
app.use(errorHandler);

async function bootstrap() {
  try {
    await connectDB();

    // Apply any pending database migrations before starting the server
    const { runMigrations } = require('./db/migrate-auto');
    try {
      if (process.env.RUN_MIGRATIONS === 'true') await runMigrations();
    } catch (err) {
      logger.error('Auto-migration failed — starting server anyway', { error: err.message });
    }

    await connectRedis();
    await initQueue();
    initIO(server);

    server.listen(PORT, () => {
      logger.info(`Beatzy backend running on port ${PORT}`);
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        logger.error(`Port ${PORT} is already in use. Kill the process with: fuser -k ${PORT}/tcp`);
        process.exit(1);
      } else {
        throw err;
      }
    });

    if (process.env.NODE_ENV !== 'test') {
      const { redisAvailable } = require('./db/redis');
      if (redisAvailable && process.env.ENABLE_ANALYSIS_WORKER === 'true') {
        try {
          require('./workers/analysisWorker');
          logger.info('Analysis worker started (BullMQ)');
        } catch (err) {
          logger.warn('Analysis worker could not start', { error: err.message });
        }
      } else {
        logger.info('Background worker not enabled; queue execution requires explicit configuration');
      }
    }
  } catch (err) {
    logger.error('Failed to start server', { error: err.message });
    process.exit(1);
  }
}

// Render sends SIGTERM when it replaces or stops an instance; finish in-flight
// requests and release connections instead of dying mid-request.
function shutdown(signal) {
  logger.info(`${signal} received, shutting down`);
  setTimeout(() => process.exit(0), 10000).unref();
  server.close(async () => {
    try {
      const { worker } = require.cache[require.resolve('./workers/analysisWorker')]?.exports || {};
      if (worker) await worker.close();
    } catch (err) {
      logger.warn('Worker shutdown failed', { error: err.message });
    }
    const { pool } = require('./db/client');
    await pool.end().catch(() => {});
    process.exit(0);
  });
}

if (require.main === module) {
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
  bootstrap();
}

module.exports = { app, server };
