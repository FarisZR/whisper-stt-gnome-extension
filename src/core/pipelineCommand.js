// `opus` records mono voice Opus in Ogg (~24 kbit/s, ~60x smaller than the
// microphone's raw 16-bit PCM). Ogg pages are written sequentially, so the file
// can be uploaded while it is still being recorded. `wav` is a compatibility
// fallback for servers that only decode WAV (for example whisper.cpp without
// --convert); it is downsampled to the 16 kHz mono Whisper uses internally.
export const DEFAULT_AUDIO_FORMAT = 'opus';

export const AUDIO_FORMATS = Object.freeze({
    opus: Object.freeze({extension: 'ogg', mimeType: 'audio/ogg', streamable: true}),
    wav: Object.freeze({extension: 'wav', mimeType: 'audio/wav', streamable: false}),
});

const OPUS_BITRATE = 24000;

export function getAudioFormat(name) {
    return AUDIO_FORMATS[name] ?? AUDIO_FORMATS[DEFAULT_AUDIO_FORMAT];
}

function _encoderElements(audioFormat) {
    if (audioFormat === 'wav') {
        return [
            'audio/x-raw,format=S16LE,channels=1,rate=16000',
            '!',
            'wavenc',
            '!',
            'filesink',
        ];
    }

    return [
        'audio/x-raw,channels=1',
        '!',
        'opusenc',
        `bitrate=${OPUS_BITRATE}`,
        'audio-type=voice',
        '!',
        'oggmux',
        '!',
        'filesink',
        // Write each Ogg page immediately instead of filling a 64 KiB stdio
        // buffer (~20 s of Opus), so streaming uploads see audio as it arrives.
        'buffer-mode=unbuffered',
    ];
}

export function buildRecordingCommand(outputPath, audioFormat = DEFAULT_AUDIO_FORMAT) {
    return [
        'gst-launch-1.0',
        '-e',
        '-m',
        'pulsesrc',
        '!',
        'tee',
        'name=t',
        't.',
        '!',
        'queue',
        '!',
        'audioconvert',
        '!',
        'audioresample',
        '!',
        ..._encoderElements(audioFormat),
        `location=${outputPath}`,
        't.',
        '!',
        'queue',
        '!',
        'audioconvert',
        '!',
        'level',
        'interval=100000000',
        'post-messages=true',
        '!',
        'fakesink',
    ];
}
