const { createError } = require('../middleware/errorHandler');
function validateAudioBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) throw createError(415, 'Audio header is missing');
  const s = buffer.subarray(0, 12);
  const valid =
    s.subarray(0, 3).toString() === 'ID3' ||
    (s[0] === 255 && [251, 250, 243, 242, 241, 249].includes(s[1])) ||
    (s.subarray(0, 4).toString() === 'RIFF' && s.subarray(8, 12).toString() === 'WAVE') ||
    ['OggS', 'fLaC'].includes(s.subarray(0, 4).toString()) ||
    s.subarray(4, 8).toString() === 'ftyp' ||
    s.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]));
  if (!valid) throw createError(415, 'Unsupported audio header');
}
module.exports = { validateAudioBuffer };
