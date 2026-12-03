'use strict';
// RENDERER of the hidden speaker-cast window. Captures system audio ONLY (what the others say) at
// 48 kHz stereo and hands interleaved int16 PCM to main. It never opens the microphone.
(async function () {
  var api = window.castAPI;
  try {
    var stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
    stream.getVideoTracks().forEach(function (t) { t.stop(); });
    var track = stream.getAudioTracks()[0];
    if (!track || track.readyState === 'ended') throw new Error('no system audio available');
    track.addEventListener('ended', function () { api.sendError('system audio source ended'); });
    var ctx = new AudioContext({ sampleRate: 48000, sinkId: { type: 'none' } });
    await ctx.audioWorklet.addModule('/cast-audio-worklet.js');
    var node = new AudioWorkletNode(ctx, 'cast-pcm', {
      numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit',
    });
    node.port.onmessage = function (e) { api.sendPcm(e.data); };
    node.onprocessorerror = function () { api.sendError('audio processor failed'); };
    ctx.createMediaStreamSource(stream).connect(node);
  } catch (err) {
    api.sendError(err && err.message ? err.message : String(err));
  }
})();
