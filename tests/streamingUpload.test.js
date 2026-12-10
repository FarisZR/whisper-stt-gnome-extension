import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {test, assert, assertEqual, assertIncludes, assertRejects} from './harness.js';
import {startStreamingUpload} from '../src/gnome/streamingUpload.js';
import {splitBodyAndStatus, parseTranscriptionResponse} from '../src/core/transcriptionParser.js';

let Soup = null;
try {
    Soup = (await import('gi://Soup?version=3.0')).default;
} catch (_error) {
    // Streaming tests need libsoup 3 for the local test server.
}

const curl = GLib.find_program_in_path('curl');

function _sleep(milliseconds) {
    return new Promise(resolve => {
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, milliseconds, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
}

function _waitFor(condition, timeoutMs = 3000) {
    const deadline = GLib.get_monotonic_time() + timeoutMs * 1000;
    return (async () => {
        while (!condition()) {
            assert(GLib.get_monotonic_time() < deadline, 'timed out waiting for condition');
            await _sleep(20);
        }
    })();
}

function _startServer(respond) {
    const server = new Soup.Server();
    const requests = [];

    server.connect('request-started', (_server, message) => {
        const request = {path: null, chunks: [], headers: message.get_request_headers()};
        requests.push(request);
        message.connect('got-headers', () => {
            request.path = message.get_uri().get_path();
        });
        message.connect('got-chunk', (_message, chunk) => request.chunks.push(chunk.toArray()));
    });
    server.add_handler(null, (_server, message) => {
        const request = requests.at(-1);
        const {status, body} = respond(request);
        message.set_status(status, null);
        message.set_response('application/json', Soup.MemoryUse.COPY, new TextEncoder().encode(body));
    });
    server.listen_local(0, Soup.ServerListenOptions.IPV4_ONLY);

    return {
        server,
        requests,
        endpoint: `${server.get_uris()[0].to_string()}v1/audio/transcriptions`,
    };
}

function _bodyText(request) {
    const length = request.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const body = new Uint8Array(length);
    let offset = 0;
    for (const chunk of request.chunks) {
        body.set(chunk, offset);
        offset += chunk.length;
    }
    return new TextDecoder('latin1').decode(body);
}

function _tempPath(name) {
    return GLib.build_filenamev([GLib.get_tmp_dir(), `whisper-stt-${name}-${GLib.uuid_string_random()}.ogg`]);
}

function _append(path, text) {
    const stream = Gio.File.new_for_path(path).append_to(Gio.FileCreateFlags.NONE, null);
    stream.write_all(new TextEncoder().encode(text), null);
    stream.close(null);
}

const settings = {
    model: 'whisper-1',
    responseFormat: 'json',
    language: 'en',
    prompt: '@not-a-file',
    apiKey: 'secret',
};

if (Soup && curl) {
    test('streaming upload sends audio while recording and returns the response', async () => {
        const {server, requests, endpoint} = _startServer(() => ({status: 200, body: '{"text":"streamed"}'}));
        const path = _tempPath('stream');

        try {
            const upload = startStreamingUpload(path, {...settings, endpoint}, {
                mimeType: 'audio/ogg',
                pollIntervalMs: 20,
            });

            // The recorder has not created the file yet; the request must wait.
            await _sleep(100);
            _append(path, 'OggS-first-page|');
            await _waitFor(() => requests.length === 1 && _bodyText(requests[0]).includes('OggS-first-page'));

            _append(path, 'OggS-last-page');
            const result = await upload.finish();
            const {body, statusCode} = splitBodyAndStatus(result.stdout);

            assert(result.success, result.stderr);
            assertEqual(parseTranscriptionResponse(body, statusCode), 'streamed');

            const request = requests[0];
            const text = _bodyText(request);
            const boundary = request.headers.get_one('Content-Type').split('boundary=')[1];

            assertEqual(request.path, '/v1/audio/transcriptions');
            assertEqual(request.headers.get_one('Authorization'), 'Bearer secret');
            assertEqual(request.headers.get_one('Expect'), null);
            assertIncludes(text, 'name="prompt"\r\n\r\n@not-a-file\r\n');
            assertIncludes(text, 'name="language"\r\n\r\nen\r\n');
            assertIncludes(text, `filename="${GLib.path_get_basename(path)}"\r\nContent-Type: audio/ogg\r\n\r\n` +
                `OggS-first-page|OggS-last-page\r\n--${boundary}--\r\n`);
        } finally {
            server.disconnect();
            GLib.unlink(path);
        }
    });

    test('streaming upload reports server errors so the caller can fall back', async () => {
        const {server, endpoint} = _startServer(() => ({status: 400, body: '{"error":{"message":"bad body"}}'}));
        const path = _tempPath('stream-error');
        _append(path, 'OggS');

        try {
            const upload = startStreamingUpload(path, {...settings, endpoint}, {mimeType: 'audio/ogg', pollIntervalMs: 20});
            const result = await upload.finish();
            const {body, statusCode} = splitBodyAndStatus(result.stdout);

            assertEqual(statusCode, 400);
            await assertRejects(async () => parseTranscriptionResponse(body, statusCode), 'bad body');
        } finally {
            server.disconnect();
            GLib.unlink(path);
        }
    });

    test('streaming upload fails fast when the endpoint is unreachable', async () => {
        const path = _tempPath('stream-unreachable');
        _append(path, 'OggS');

        try {
            const upload = startStreamingUpload(path, {...settings, endpoint: 'http://127.0.0.1:9/v1'}, {
                mimeType: 'audio/ogg',
                pollIntervalMs: 20,
            });
            await _sleep(200);
            await assertRejects(async () => {
                const result = await upload.finish();
                const {body, statusCode} = splitBodyAndStatus(result.stdout);
                if (!result.success && statusCode === 0)
                    throw new Error(result.stderr || 'failed');
                parseTranscriptionResponse(body, statusCode);
            });
        } finally {
            GLib.unlink(path);
        }
    });

    test('aborting a streaming upload stops curl and rejects finish', async () => {
        const {server, endpoint} = _startServer(() => ({status: 200, body: '{"text":"late"}'}));
        const path = _tempPath('stream-abort');
        _append(path, 'OggS');

        try {
            const upload = startStreamingUpload(path, {...settings, endpoint}, {mimeType: 'audio/ogg', pollIntervalMs: 20});
            const cancellable = new Gio.Cancellable();
            await _sleep(100);
            const finishing = upload.finish(cancellable);
            cancellable.cancel();

            await assertRejects(() => finishing, 'cancelled');
        } finally {
            server.disconnect();
            GLib.unlink(path);
        }
    });
}
