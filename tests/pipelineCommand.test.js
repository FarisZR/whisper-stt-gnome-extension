import {test, assert, assertEqual} from './harness.js';
import {buildRecordingCommand, getAudioFormat} from '../src/core/pipelineCommand.js';

test('buildRecordingCommand creates a gst-launch argv list', async () => {
    const argv = buildRecordingCommand('/tmp/sample.ogg');

    assertEqual(argv[0], 'gst-launch-1.0');
    assert(argv.includes('-e'));
    assert(argv.includes('pulsesrc'));
    assert(argv.includes('level'));
    assert(argv.includes('post-messages=true'));
    assert(argv.includes('location=/tmp/sample.ogg'));
});

test('buildRecordingCommand encodes mono Opus in Ogg by default', async () => {
    const argv = buildRecordingCommand('/tmp/sample.ogg');

    assert(!argv.includes('wavenc'), 'recording must not upload uncompressed WAV');
    assert(argv.includes('opusenc'));
    assert(argv.includes('oggmux'));
    assert(argv.includes('audio-type=voice'));
    assert(argv.includes('buffer-mode=unbuffered'), 'Ogg pages must reach disk while recording');
    assert(argv.some(arg => /^bitrate=\d+$/.test(arg)));
    assert(argv.some(arg => arg.startsWith('audio/x-raw') && arg.includes('channels=1')));
});

test('buildRecordingCommand records 16 kHz mono WAV when requested', async () => {
    const argv = buildRecordingCommand('/tmp/sample.wav', 'wav');

    assert(argv.includes('wavenc'));
    assert(!argv.includes('opusenc'));
    assert(argv.includes('audio/x-raw,format=S16LE,channels=1,rate=16000'));
    assert(argv.includes('location=/tmp/sample.wav'));
});

test('getAudioFormat describes file type and streamability', () => {
    assertEqual(getAudioFormat('opus').extension, 'ogg');
    assertEqual(getAudioFormat('opus').mimeType, 'audio/ogg');
    assert(getAudioFormat('opus').streamable);
    assertEqual(getAudioFormat('wav').extension, 'wav');
    assert(!getAudioFormat('wav').streamable);
    assertEqual(getAudioFormat('bogus').extension, 'ogg');
});
