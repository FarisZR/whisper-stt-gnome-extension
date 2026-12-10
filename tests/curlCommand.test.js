import {test, assert, assertEqual} from './harness.js';
import {buildCurlArgs, buildStreamingCurlArgs} from '../src/core/curlCommand.js';

const baseSettings = {
    endpoint: 'https://api.openai.com/v1/audio/transcriptions',
    model: 'whisper-1',
    apiKey: 'secret',
    language: '',
    prompt: '',
    responseFormat: 'json',
    proxyEnabled: false,
    proxyType: 'socks5',
    proxyHost: '',
    proxyPort: '1080',
    proxyUsername: '',
    proxyPassword: '',
    bypassVpnEnabled: false,
    bypassVpnInterface: '',
};

test('buildCurlArgs includes bearer header when api key exists', () => {
    const args = buildCurlArgs(baseSettings, '/tmp/audio.wav');

    assertEqual(args[0], 'curl');
    assert(args.includes('Authorization: Bearer secret'));
    assert(args.includes('file=@/tmp/audio.wav;type=audio/wav'));
    assert(args.includes('model=whisper-1'));
});

test('buildCurlArgs labels Ogg Opus uploads as audio/ogg', () => {
    const args = buildCurlArgs(baseSettings, '/tmp/audio.ogg');
    assert(args.includes('file=@/tmp/audio.ogg;type=audio/ogg'));
});

test('buildCurlArgs leaves unknown audio types for curl to infer', () => {
    const args = buildCurlArgs(baseSettings, '/tmp/audio.bin');
    assert(args.includes('file=@/tmp/audio.bin'));
});

test('buildCurlArgs omits bearer header when api key is empty', () => {
    const args = buildCurlArgs({...baseSettings, apiKey: ''}, '/tmp/audio.wav');
    assert(!args.some(arg => arg.includes('Authorization: Bearer')));
});

test('buildCurlArgs adds optional language and prompt fields', () => {
    const args = buildCurlArgs({
        ...baseSettings,
        language: 'en',
        prompt: 'meeting notes',
        responseFormat: 'text',
    }, '/tmp/audio.wav');

    assert(args.includes('language=en'));
    assert(args.includes('prompt=meeting notes'));
    assert(args.includes('response_format=text'));
});

test('buildCurlArgs skips blank optional form fields', () => {
    const args = buildCurlArgs({
        ...baseSettings,
        language: '  ',
        prompt: null,
        responseFormat: '',
    }, '/tmp/audio.wav');

    assert(!args.some(arg => arg === 'language=  '));
    assert(!args.some(arg => arg.startsWith('prompt=')));
    assert(!args.some(arg => arg === 'response_format='));
});

test('buildCurlArgs omits proxy when proxy is disabled', () => {
    const args = buildCurlArgs(baseSettings, '/tmp/audio.wav');
    assert(!args.includes('--proxy'));
});

test('buildCurlArgs adds socks5h proxy without auth', () => {
    const args = buildCurlArgs({
        ...baseSettings,
        proxyEnabled: true,
        proxyHost: '127.0.0.1',
        proxyPort: '9050',
    }, '/tmp/audio.wav');

    assert(args.includes('--proxy'));
    assert(args.includes('socks5h://127.0.0.1:9050'));
});

test('buildCurlArgs adds http proxy without auth', () => {
    const args = buildCurlArgs({
        ...baseSettings,
        proxyEnabled: true,
        proxyType: 'http',
        proxyHost: '127.0.0.1',
        proxyPort: '3128',
    }, '/tmp/audio.wav');

    assert(args.includes('--proxy'));
    assert(args.includes('http://127.0.0.1:3128'));
});

test('buildCurlArgs adds socks5h proxy with auth when username exists', () => {
    const args = buildCurlArgs({
        ...baseSettings,
        proxyEnabled: true,
        proxyHost: '127.0.0.1',
        proxyPort: '9050',
        proxyUsername: 'alice',
        proxyPassword: 'secretpass',
    }, '/tmp/audio.wav');

    assert(args.includes('--proxy'));
    assert(args.includes('socks5h://127.0.0.1:9050'));
    assert(args.includes('--proxy-user'));
    assert(args.includes('alice:secretpass'));
});

test('buildCurlArgs adds http proxy with auth when username exists', () => {
    const args = buildCurlArgs({
        ...baseSettings,
        proxyEnabled: true,
        proxyType: 'http',
        proxyHost: '127.0.0.1',
        proxyPort: '3128',
        proxyUsername: 'alice',
        proxyPassword: 'secretpass',
    }, '/tmp/audio.wav');

    assert(args.includes('--proxy'));
    assert(args.includes('http://127.0.0.1:3128'));
    assert(args.includes('--proxy-user'));
    assert(args.includes('alice:secretpass'));
});

test('buildCurlArgs ignores auth when username is blank', () => {
    const args = buildCurlArgs({
        ...baseSettings,
        proxyEnabled: true,
        proxyHost: '127.0.0.1',
        proxyPort: '9050',
        proxyUsername: ' ',
        proxyPassword: 'secretpass',
    }, '/tmp/audio.wav');

    assert(args.includes('socks5h://127.0.0.1:9050'));
    assert(!args.some(arg => arg.includes('@127.0.0.1:9050')));
});

test('buildCurlArgs adds interface binding when bypass vpn is enabled', () => {
    const args = buildCurlArgs({
        ...baseSettings,
        bypassVpnEnabled: true,
        bypassVpnInterface: 'enp6s0',
    }, '/tmp/audio.wav');

    assert(args.includes('--interface'));
    assert(args.includes('enp6s0'));
});

test('buildCurlArgs skips interface binding when bypass vpn interface is blank', () => {
    const args = buildCurlArgs({
        ...baseSettings,
        bypassVpnEnabled: true,
        bypassVpnInterface: '  ',
    }, '/tmp/audio.wav');

    assert(!args.includes('--interface'));
});

test('buildCurlArgs supports proxy auth with username only', () => {
    const args = buildCurlArgs({
        ...baseSettings,
        proxyEnabled: true,
        proxyHost: '127.0.0.1',
        proxyPort: '9050',
        proxyUsername: 'alice',
        proxyPassword: '',
    }, '/tmp/audio.wav');

    assert(args.includes('--proxy'));
    assert(args.includes('socks5h://127.0.0.1:9050'));
    assert(args.includes('--proxy-user'));
    assert(args.includes('alice'));
    assert(!args.includes('alice:'));
});

test('buildCurlArgs sends text fields literally and skips Expect: 100-continue', () => {
    const args = buildCurlArgs({...baseSettings, prompt: '@/etc/passwd'}, '/tmp/audio.ogg');
    const promptIndex = args.indexOf('prompt=@/etc/passwd');

    assert(promptIndex > 0);
    assertEqual(args[promptIndex - 1], '--form-string');
    assertEqual(args[args.indexOf('model=whisper-1') - 1], '--form-string');
    assertEqual(args[args.indexOf('Expect:') - 1], '--header');
});

test('buildStreamingCurlArgs uploads a multipart body from stdin', () => {
    const args = buildStreamingCurlArgs({
        ...baseSettings,
        bypassVpnEnabled: true,
        bypassVpnInterface: 'enp6s0',
    }, 'BOUNDARY');

    assertEqual(args[0], 'curl');
    assertEqual(args[args.indexOf('--upload-file') + 1], '-');
    assertEqual(args[args.indexOf('--request') + 1], 'POST');
    assert(args.includes('Content-Type: multipart/form-data; boundary=BOUNDARY'));
    assert(args.includes('Expect:'));
    assert(args.includes('Authorization: Bearer secret'));
    assert(args.includes('enp6s0'));
    assert(args.includes(baseSettings.endpoint));
    assert(!args.includes('--form'));
});
