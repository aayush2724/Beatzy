const { v4: uuidv4 } = require('uuid');
const axios = require('axios');
const { URL } = require('url');
const fs = require('fs');
const pathMod = require('path');
const AudioModel = require('../models/AudioModel');
const { createError } = require('../middleware/errorHandler');
const { uploadToS3 } = require('../services/storage');
const { enqueueAnalysisJob } = require('../services/queue');
const { PLAN_LIMITS } = require('../middleware/rateLimit');
const logger = require('../utils/logger');
const { validateAudioBuffer } = require('../services/audioValidation');

const ML_SERVICE_URL = process.env.ML_SERVICE_URL || 'http://localhost:8000';
const ML_HEADERS = process.env.ML_SERVICE_TOKEN ? { 'X-Service-Token': process.env.ML_SERVICE_TOKEN } : {};
const LOCAL_STORAGE_DIR = process.env.LOCAL_STORAGE_DIR || '/tmp/beatzy-audio';

const ALLOWED_AUDIO_HOSTS = [
  'open.spotify.com',
  'i.scdn.co',
  'audio-ak-spotify-com.akamaized.net',
  'files.freemusicarchive.org',
  'soundcloud.com',
  'sndcdn.com',
  'itunes.apple.com',
  'audio.itunes.apple.com',
];

const PRIVATE_IP_RANGES = [
  /^127\./,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\./,
  /^::1$/,
  /^fc00:/,
  /^fe80:/,
  /^localhost$/i,
];

function isUrlSafe(targetUrl) {
  try {
    const parsed = new URL(targetUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    if (PRIVATE_IP_RANGES.some(re => re.test(parsed.hostname))) return false;
    const host = parsed.hostname.toLowerCase();
    if (ALLOWED_AUDIO_HOSTS.some(h => host === h || host.endsWith('.' + h))) return true;
    return false;
  } catch {
    return false;
  }
}

const AUDIO_MIME_MAP = {
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.webm': 'audio/webm',
};

// Reverse of AUDIO_MIME_MAP, plus the aliases CDNs actually send.
const MIME_EXT_MAP = {
  'audio/mpeg': '.mp3', 'audio/mp3': '.mp3',
  'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/wave': '.wav',
  'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/aac': '.m4a', 'audio/aacp': '.m4a',
  // What the iTunes preview CDN actually sends for its .m4a previews.
  'audio/x-m4p': '.m4a',
  'audio/ogg': '.ogg', 'audio/opus': '.ogg',
  'audio/flac': '.flac', 'audio/x-flac': '.flac',
  'audio/webm': '.webm', 'video/webm': '.webm',
};

/**
 * Work out the real container of a downloaded preview.
 *
 * iTunes previews are AAC in an .m4a container, so storing them as .mp3 with
 * an audio/mpeg type made every decoder that trusts the extension (YAMNet's
 * soundfile reader, ffmpeg/fpcalc) fail on them.
 */
function resolveAudioType(contentType, url) {
  const declared = (contentType || '').split(';')[0].trim().toLowerCase();
  if (MIME_EXT_MAP[declared]) {
    return { ext: MIME_EXT_MAP[declared], mimeType: declared };
  }

  try {
    const ext = pathMod.extname(new URL(url).pathname).toLowerCase();
    if (AUDIO_MIME_MAP[ext]) return { ext, mimeType: AUDIO_MIME_MAP[ext] };
  } catch {
    /* fall through to the default below */
  }

  return { ext: '.mp3', mimeType: 'audio/mpeg' };
}

class AudioController {
  static async upload(req, res) {
    if (!req.file) throw createError(400, 'No audio file provided');

    const plan = req.user.plan || 'free';
    const maxSize = PLAN_LIMITS[plan].uploadSizeMB * 1024 * 1024;
    if (req.file.size > maxSize) {
      throw createError(413, `File exceeds ${PLAN_LIMITS[plan].uploadSizeMB}MB limit for your plan`);
    }

    validateAudioBuffer(req.file.buffer);
    const jobId = uuidv4();
    const s3Key = `audio/${req.user.id}/${jobId}/${req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;

    const s3Url = await uploadToS3(req.file.buffer, s3Key, req.file.mimetype);

    const job = await AudioModel.createJob({
      id: jobId,
      userId: req.user.id,
      originalFilename: req.file.originalname,
      s3Key,
      s3Url,
      fileSize: req.file.size,
      mimeType: req.file.mimetype,
      status: 'queued'
    });

    await enqueueAnalysisJob({
      jobId,
      userId: req.user.id,
      s3Key,
      s3Url,
      originalFilename: req.file.originalname,
    });

    logger.info('Audio job queued', { jobId, userId: req.user.id });

    res.status(202).json({
      success: true,
      data: {
        jobId: job.id,
        status: job.status,
        createdAt: job.created_at,
        message: 'Audio uploaded and queued for analysis',
      },
    });
  }

  static async uploadBatch(req, res) {
    const files = req.files || [];
    if (!files.length) throw createError(400, 'No audio files provided');
    for (const file of files) validateAudioBuffer(file.buffer);

    const plan = req.user.plan || 'free';
    const batchLimit = PLAN_LIMITS[plan].batchSize || 1;
    if (files.length > batchLimit) {
      throw createError(413, `Batch limit is ${batchLimit} files for your plan`);
    }

    const jobs = [];
    for (const file of files) {
      const maxSize = PLAN_LIMITS[plan].uploadSizeMB * 1024 * 1024;
      if (file.size > maxSize) continue;

      const jobId = uuidv4();
      const s3Key = `audio/${req.user.id}/${jobId}/${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      const s3Url = await uploadToS3(file.buffer, s3Key, file.mimetype);

      const job = await AudioModel.createJob({
        id: jobId,
        userId: req.user.id,
        originalFilename: file.originalname,
        s3Key,
        s3Url,
        fileSize: file.size,
        mimeType: file.mimetype,
        status: 'queued'
      });

      await enqueueAnalysisJob({
        jobId,
        userId: req.user.id,
        s3Key,
        s3Url,
        originalFilename: file.originalname,
      });

      jobs.push({ jobId: job.id, status: job.status, filename: file.originalname });
    }

    res.status(202).json({ success: true, data: { jobs, count: jobs.length } });
  }

  static async search(req, res) {
    const { q, limit } = req.query;
    if (!q) throw createError(400, 'Query parameter "q" is required');

    try {
      try {
        const { data } = await axios.get(`${ML_SERVICE_URL}/spotify/search`, {
          params: { q: String(q).slice(0, 200), limit: Math.min(20, parseInt(limit, 10) || 10) },
          timeout: 15000,
          headers: ML_HEADERS,
        });
        if (data?.data?.length) {
          return res.json(data);
        }
      } catch (mlErr) {
        logger.warn('ML service search failed, falling back to iTunes', { error: mlErr.message });
      }

      const itunesResponse = await axios.get('https://itunes.apple.com/search', {
        params: { term: String(q).slice(0, 200), entity: 'song', limit: Math.min(20, parseInt(limit, 10) || 10) },
        timeout: 10000,
      });

      const tracks = (itunesResponse.data.results || [])
        .filter((item) => item.wrapperType === 'track')
        .map((track) => ({
          spotify_id: String(track.trackId),
          title: track.trackName,
          artist: track.artistName,
          album: track.collectionName,
          cover_url: (track.artworkUrl100 || '').replace('100x100', '600x600'),
          preview_url: track.previewUrl,
          duration_ms: track.trackTimeMillis,
          source: 'itunes',
        }));

      return res.json({ success: true, data: tracks });
    } catch (err) {
      logger.error('Song search failed', { error: err.message });
      throw createError(502, 'Song search service unavailable');
    }
  }

  static async analyzeUrl(req, res) {
    const { url, title, artist } = req.body;
    if (!url) throw createError(400, 'Field "url" is required');

    if (!isUrlSafe(url)) {
      throw createError(400, 'URL not allowed. Only public audio CDN URLs are accepted.');
    }

    let audioBuffer;
    let audioType;
    try {
      const response = await axios.get(url, {
        responseType: 'arraybuffer',
        timeout: 30000,
        maxContentLength: 50 * 1024 * 1024,
        // Redirects are not re-checked against the allowlist, so an allowed
        // host could bounce us at an internal address. Refuse to follow them.
        maxRedirects: 0,
      });
      audioBuffer = Buffer.from(response.data);
      audioType = resolveAudioType(response.headers['content-type'], url);
    } catch (err) {
      logger.error('Failed to download remote audio', { url, error: err.message });
      throw createError(502, 'Could not download audio from the provided URL');
    }

    validateAudioBuffer(audioBuffer);
    const jobId = uuidv4();
    const safeTitle = (title || 'preview').replace(/[^a-zA-Z0-9]/g, ' ').trim();
    const safeArtist = (artist || '').replace(/[^a-zA-Z0-9]/g, ' ').trim();
    const filename = safeArtist
      ? `${safeArtist} - ${safeTitle}${audioType.ext}`
      : `${safeTitle.replace(/\s+/g, '_')}${audioType.ext}`;
    const s3Key = `audio/${req.user.id}/${jobId}/${filename.replace(/[^a-zA-Z0-9._ -]/g, '_')}`;

    const s3Url = await uploadToS3(audioBuffer, s3Key, audioType.mimeType);

    const job = await AudioModel.createJob({
      id: jobId,
      userId: req.user.id,
      originalFilename: filename,
      s3Key,
      s3Url,
      fileSize: audioBuffer.length,
      mimeType: audioType.mimeType,
      status: 'queued'
    });

    await enqueueAnalysisJob({
      jobId,
      userId: req.user.id,
      s3Key,
      s3Url,
      originalFilename: filename,
    });

    logger.info('Remote audio job queued', { jobId, userId: req.user.id, title, artist });

    res.status(202).json({
      success: true,
      data: {
        jobId: job.id,
        status: job.status,
        createdAt: job.created_at,
        message: 'Audio downloaded and queued for analysis',
      },
    });
  }

  static async getJob(req, res) {
    const job = await AudioModel.getJobById(req.params.jobId, req.user.id);
    if (!job) throw createError(404, 'Job not found');
    res.json({ success: true, data: job });
  }

  static async getHistory(req, res) {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const offset = (page - 1) * limit;

    const { mood, bpm_min, bpm_max, key, search } = req.query;

    const { jobs, total } = await AudioModel.getHistory({
      userId: req.user.id,
      limit,
      offset,
      mood,
      bpmMin: bpm_min,
      bpmMax: bpm_max,
      key,
      search
    });

    res.json({
      success: true,
      data: {
        jobs,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit),
        },
      },
    });
  }

  static async deleteJob(req, res) {
    const deleted = await AudioModel.deleteJob(req.params.jobId, req.user.id);
    if (!deleted) throw createError(404, 'Job not found');
    res.json({ success: true, message: 'Job deleted' });
  }

  static async getFile(req, res) {
    const key = decodeURIComponent(req.params.encodedKey);

    // Keys are laid out as `audio/<userId>/<jobId>/<filename>`. Without this
    // check any authenticated user could stream another user's uploads just by
    // swapping the id in the path.
    const [prefix, ownerId] = key.split('/');
    if (prefix !== 'audio' || ownerId !== req.user.id) {
      return res.status(403).json({ success: false, error: { message: 'Forbidden' } });
    }

    const root = pathMod.resolve(LOCAL_STORAGE_DIR);
    const fullPath = pathMod.resolve(root, key);

    // `startsWith(root)` alone would also accept a sibling like `<root>-evil`.
    if (fullPath !== root && !fullPath.startsWith(root + pathMod.sep)) {
      return res.status(403).json({ success: false, error: { message: 'Forbidden' } });
    }
    if (!fs.existsSync(fullPath)) {
      return res.status(404).json({ success: false, error: { message: 'File not found' } });
    }

    const ext = pathMod.extname(fullPath).toLowerCase();
    const contentType = AUDIO_MIME_MAP[ext] || 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    fs.createReadStream(fullPath).pipe(res);
  }
}

module.exports = { AudioController };
