import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {buildStreamingCurlArgs} from '../core/curlCommand.js';
import {
    buildMultipartEpilogue,
    buildMultipartPreamble,
    buildTranscriptionFields,
} from '../core/multipartBody.js';

const POLL_INTERVAL_MS = 100;
const READ_CHUNK_BYTES = 64 * 1024;

const _encoder = new TextEncoder();
const _decoder = new TextDecoder();

// Gio async calls use explicit finish functions: GNOME Shell globally
// promisifies some Gio methods with different finish variants.
function _gioCall(begin, finish) {
    return new Promise((resolve, reject) => {
        begin((source, result) => {
            try {
                resolve(finish(source, result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

async function _collectText(stream) {
    if (!stream)
        return '';

    const sink = Gio.MemoryOutputStream.new_resizable();
    try {
        await _gioCall(
            callback => sink.splice_async(stream,
                Gio.OutputStreamSpliceFlags.CLOSE_SOURCE | Gio.OutputStreamSpliceFlags.CLOSE_TARGET,
                GLib.PRIORITY_DEFAULT, null, callback),
            (source, result) => source.splice_finish(result)
        );
    } catch (_error) {
        // A killed process may truncate its output; return what was read.
        sink.close(null);
    }

    return _decoder.decode(sink.steal_as_bytes().toArray());
}

function _cancelledError() {
    return new Gio.IOErrorEnum({code: Gio.IOErrorEnum.CANCELLED, message: 'Streaming upload cancelled'});
}

class StreamingUpload {
    constructor(process, path, boundary, preamble, pollIntervalMs) {
        this._process = process;
        this._file = Gio.File.new_for_path(path);
        this._boundary = boundary;
        this._pollIntervalMs = pollIntervalMs;
        this._stdin = process.get_stdin_pipe();
        this._cancellable = new Gio.Cancellable();
        this._error = null;
        this._stopping = false;
        this._aborted = false;
        this._finished = false;
        this._done = false;
        this._wake = null;
        this._writeChain = Promise.resolve();
        this._exited = _gioCall(
            callback => process.wait_async(null, callback),
            (source, result) => source.wait_finish(result)
        ).catch(() => {});
        this._output = Promise.all([
            _collectText(process.get_stdout_pipe()),
            _collectText(process.get_stderr_pipe()),
        ]);

        void this._write(_encoder.encode(preamble));
        this._pump = this._pumpFile();
    }

    _write(bytes) {
        this._writeChain = this._writeChain.then(async () => {
            if (this._error || bytes.length === 0)
                return;

            try {
                await _gioCall(
                    callback => this._stdin.write_all_async(bytes, GLib.PRIORITY_DEFAULT, this._cancellable, callback),
                    (source, result) => source.write_all_finish(result)
                );
            } catch (error) {
                this._error ??= error;
            }
        });

        return this._writeChain;
    }

    async _openFile() {
        try {
            return await _gioCall(
                callback => this._file.read_async(GLib.PRIORITY_DEFAULT, this._cancellable, callback),
                (source, result) => source.read_finish(result)
            );
        } catch (error) {
            if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                return null;
            throw error;
        }
    }

    async _copyAvailable(stream) {
        while (!this._error) {
            const bytes = await _gioCall(
                callback => stream.read_bytes_async(READ_CHUNK_BYTES, GLib.PRIORITY_DEFAULT, this._cancellable, callback),
                (source, result) => source.read_bytes_finish(result)
            );
            if (bytes.get_size() === 0)
                return;

            await this._write(bytes.toArray());
        }
    }

    _sleep() {
        if (this._stopping || this._aborted)
            return Promise.resolve();

        return new Promise(resolve => {
            const sourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._pollIntervalMs, () => {
                this._wake = null;
                resolve();
                return GLib.SOURCE_REMOVE;
            });
            this._wake = () => {
                GLib.source_remove(sourceId);
                this._wake = null;
                resolve();
            };
        });
    }

    // Tails the recording: the encoder appends Ogg pages, reads past the
    // current end simply return 0 bytes until more audio is written.
    async _pumpFile() {
        let stream = null;

        try {
            while (!this._error && !this._aborted) {
                const finalPass = this._stopping;

                stream ??= await this._openFile();
                if (stream)
                    await this._copyAvailable(stream);

                if (finalPass) {
                    if (!stream)
                        throw new Error('Recording file was never created');
                    break;
                }

                await this._sleep();
            }
        } catch (error) {
            this._error ??= error;
        } finally {
            stream?.close_async(GLib.PRIORITY_DEFAULT, null, null);
        }
    }

    // Call once the recorder has stopped and the file is complete.
    async finish(cancellable = null) {
        if (this._finished)
            throw new Error('Streaming upload already finished');
        this._finished = true;

        const cancelId = cancellable?.connect(() => this.abort()) ?? 0;

        try {
            this._stopping = true;
            this._wake?.();
            await this._pump;
            await this._write(_encoder.encode(buildMultipartEpilogue(this._boundary)));

            try {
                await _gioCall(
                    callback => this._stdin.close_async(GLib.PRIORITY_DEFAULT, null, callback),
                    (source, result) => source.close_finish(result)
                );
            } catch (error) {
                this._error ??= error;
            }

            await this._exited;
            const [stdout, stderr] = await this._output;

            if (this._aborted)
                throw _cancelledError();
            if (this._error) {
                const detail = stderr.trim() || this._error.message;
                throw new Error(`Streaming upload failed: ${detail}`);
            }

            return {stdout, stderr, success: this._process.get_successful()};
        } finally {
            this._done = true;
            if (cancelId)
                cancellable.disconnect(cancelId);
        }
    }

    abort() {
        if (this._aborted || this._done)
            return;

        this._aborted = true;
        this._cancellable.cancel();
        this._wake?.();

        try {
            this._process.force_exit();
        } catch (_error) {
            // Already exited.
        }
    }
}

export function startStreamingUpload(path, settings, {
    mimeType,
    filename = GLib.path_get_basename(path),
    pollIntervalMs = POLL_INTERVAL_MS,
} = {}) {
    const boundary = `whisper-stt-${GLib.uuid_string_random()}`;
    const process = Gio.Subprocess.new(buildStreamingCurlArgs(settings, boundary),
        Gio.SubprocessFlags.STDIN_PIPE |
        Gio.SubprocessFlags.STDOUT_PIPE |
        Gio.SubprocessFlags.STDERR_PIPE);
    const preamble = buildMultipartPreamble(boundary, buildTranscriptionFields(settings), {
        filename,
        mimeType,
    });

    return new StreamingUpload(process, path, boundary, preamble, pollIntervalMs);
}
