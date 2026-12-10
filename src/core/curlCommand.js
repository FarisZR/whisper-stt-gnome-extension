import {buildTranscriptionFields} from './multipartBody.js';

const AUDIO_MIME_TYPES = {
    ogg: 'audio/ogg',
    opus: 'audio/ogg',
    wav: 'audio/wav',
};

function _fileField(audioPath) {
    const extension = audioPath.split('.').pop().toLowerCase();
    const mimeType = AUDIO_MIME_TYPES[extension];

    return mimeType ? `file=@${audioPath};type=${mimeType}` : `file=@${audioPath}`;
}

function _buildProxyOptions(settings) {
    if (settings.proxyEnabled !== true)
        return null;

    if (typeof settings.proxyHost !== 'string' || settings.proxyHost.trim().length === 0)
        return null;

    const host = settings.proxyHost.trim();
    const port = typeof settings.proxyPort === 'string' && settings.proxyPort.trim().length > 0
        ? settings.proxyPort.trim()
        : '1080';

    const proxyType = settings.proxyType === 'http' ? 'http' : 'socks5';
    const username = typeof settings.proxyUsername === 'string' ? settings.proxyUsername.trim() : '';
    const password = typeof settings.proxyPassword === 'string' ? settings.proxyPassword.trim() : '';
    const protocol = proxyType === 'http' ? 'http' : 'socks5h';
    const options = [
        '--proxy',
        `${protocol}://${host}:${port}`,
    ];

    if (username.length > 0)
        options.push('--proxy-user', password.length > 0 ? `${username}:${password}` : username);

    return options;
}

function _buildConnectionArgs(settings) {
    const args = [
        // Never wait for a "100 Continue" round trip (up to 1 s) before sending audio.
        '--header',
        'Expect:',
    ];

    if (settings.bypassVpnEnabled === true &&
        typeof settings.bypassVpnInterface === 'string' &&
        settings.bypassVpnInterface.trim().length > 0) {
        args.push('--interface', settings.bypassVpnInterface.trim());
    }

    if (typeof settings.apiKey === 'string' && settings.apiKey.trim().length > 0)
        args.push('--header', `Authorization: Bearer ${settings.apiKey.trim()}`);

    const proxyOptions = _buildProxyOptions(settings);

    if (proxyOptions)
        args.push(...proxyOptions);

    return args;
}

export function buildCurlArgs(settings, audioPath) {
    const args = [
        'curl',
        '--silent',
        '--show-error',
        '--write-out',
        '\n%{http_code}',
        '--request',
        'POST',
        settings.endpoint,
        '--form',
        _fileField(audioPath),
    ];

    // --form-string keeps values such as a prompt starting with "@" or "<"
    // from being read as local file paths.
    for (const [name, value] of buildTranscriptionFields(settings))
        args.push('--form-string', `${name}=${value}`);

    args.push(..._buildConnectionArgs(settings));

    return args;
}

// Starts a POST whose multipart body is read from stdin as it is written, so the
// connection, TLS handshake and audio upload all happen while recording.
export function buildStreamingCurlArgs(settings, boundary) {
    return [
        'curl',
        '--silent',
        '--show-error',
        '--write-out',
        '\n%{http_code}',
        '--request',
        'POST',
        '--upload-file',
        '-',
        '--header',
        `Content-Type: multipart/form-data; boundary=${boundary}`,
        settings.endpoint,
        ..._buildConnectionArgs(settings),
    ];
}
