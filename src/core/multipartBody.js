// Hand-built multipart/form-data framing for uploads whose file part is
// streamed while it is still being recorded (curl's --form must know the whole
// file up front).

function _escapeQuoted(value) {
    return value.replace(/["\\\r\n]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

export function buildTranscriptionFields(settings) {
    const fields = [['model', settings.model]];

    for (const [name, value] of [
        ['response_format', settings.responseFormat],
        ['language', settings.language],
        ['prompt', settings.prompt],
    ]) {
        if (typeof value === 'string' && value.trim().length > 0)
            fields.push([name, value]);
    }

    return fields;
}

export function buildMultipartPreamble(boundary, fields, {filename, mimeType}) {
    let preamble = '';

    for (const [name, value] of fields) {
        preamble += `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="${_escapeQuoted(name)}"\r\n\r\n` +
            `${value}\r\n`;
    }

    return `${preamble}--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="${_escapeQuoted(filename)}"\r\n` +
        `Content-Type: ${mimeType}\r\n\r\n`;
}

export function buildMultipartEpilogue(boundary) {
    return `\r\n--${boundary}--\r\n`;
}
