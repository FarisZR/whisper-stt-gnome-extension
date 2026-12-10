import {test, assertDeepEqual, assertEqual} from './harness.js';
import {
    buildMultipartEpilogue,
    buildMultipartPreamble,
    buildTranscriptionFields,
} from '../src/core/multipartBody.js';

test('buildTranscriptionFields keeps model and non-blank options', () => {
    assertDeepEqual(buildTranscriptionFields({
        model: 'whisper-1',
        responseFormat: 'json',
        language: ' ',
        prompt: 'notes',
    }), [['model', 'whisper-1'], ['response_format', 'json'], ['prompt', 'notes']]);
});

test('multipart framing places text fields before the streamed file part', () => {
    const preamble = buildMultipartPreamble('B', [['model', 'm'], ['prompt', 'a\r\nb']], {
        filename: 'rec"ording.ogg',
        mimeType: 'audio/ogg',
    });

    assertEqual(preamble,
        '--B\r\nContent-Disposition: form-data; name="model"\r\n\r\nm\r\n' +
        '--B\r\nContent-Disposition: form-data; name="prompt"\r\n\r\na\r\nb\r\n' +
        '--B\r\nContent-Disposition: form-data; name="file"; filename="rec%22ording.ogg"\r\n' +
        'Content-Type: audio/ogg\r\n\r\n');
    assertEqual(buildMultipartEpilogue('B'), '\r\n--B--\r\n');
});
