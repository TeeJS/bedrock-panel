'use strict';
// vban.js -- the sending half of VBAN's audio sub-protocol, as Music Assistant's VBAN Receiver reads it:
// a 28-byte header followed by interleaved signed 16-bit stereo PCM, 256 sample frames per packet.
// Pure packet building here; the socket lives in meetingCast.js.

const SAMPLE_RATE = 48000;
const SAMPLE_RATE_INDEX = 3;   // position of 48000 in VBAN's sample-rate table
const CHANNELS = 2;
const FRAMES_PER_PACKET = 256;
const BYTES_PER_PACKET = FRAMES_PER_PACKET * CHANNELS * 2;
const FORMAT_INT16 = 1;
const DEFAULT_PORT = 6980;
const DEFAULT_STREAM = 'MeetingAudio';

// Music Assistant accepts letters and numbers only, 16 characters at most.
function safeStreamName(name) {
  return String(name || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 16) || DEFAULT_STREAM;
}

function buildHeader(streamName, counter) {
  const h = Buffer.alloc(28);
  h.write('VBAN', 0, 'ascii');
  h[4] = SAMPLE_RATE_INDEX;
  h[5] = FRAMES_PER_PACKET - 1;
  h[6] = CHANNELS - 1;
  h[7] = FORMAT_INT16;
  h.write(safeStreamName(streamName), 8, 16, 'ascii');
  h.writeUInt32LE(counter >>> 0, 24);
  return h;
}

// Feed it PCM chunks of any size; it returns whole packets and keeps the remainder.
function createPacketizer(streamName) {
  let rest = Buffer.alloc(0);
  let counter = 0;
  return {
    push(pcm) {
      let data = rest.length ? Buffer.concat([rest, pcm]) : Buffer.from(pcm);
      const out = [];
      while (data.length >= BYTES_PER_PACKET) {
        out.push(Buffer.concat([buildHeader(streamName, counter++), data.subarray(0, BYTES_PER_PACKET)]));
        data = data.subarray(BYTES_PER_PACKET);
      }
      rest = Buffer.from(data);
      return out;
    },
  };
}

module.exports = {
  createPacketizer, buildHeader, safeStreamName,
  SAMPLE_RATE, CHANNELS, FRAMES_PER_PACKET, BYTES_PER_PACKET, DEFAULT_PORT, DEFAULT_STREAM,
};
