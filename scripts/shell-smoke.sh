#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ "${1:-}" != --session ]]; then
    SMOKE_DIR="$(mktemp -d)"
    trap 'rm -rf "$SMOKE_DIR"' EXIT
    "$ROOT_DIR/scripts/package.sh" "$SMOKE_DIR/bundles"
    export XDG_DATA_HOME="$SMOKE_DIR/data" XDG_CONFIG_HOME="$SMOKE_DIR/config"
    export WAYLAND_DISPLAY="whisper-smoke-$$" GTK_A11Y=none GDK_BACKEND=wayland
    export GI_TYPELIB_PATH="/usr/lib64/gnome-shell/girepository-1.0:${GI_TYPELIB_PATH:-}"
    export LD_LIBRARY_PATH="/usr/lib64/gnome-shell:${LD_LIBRARY_PATH:-}"
    export SMOKE_EXTENSION="$XDG_DATA_HOME/gnome-shell/extensions/whisper-stt@fariszr.com"
    mkdir -p "$SMOKE_EXTENSION" "$XDG_CONFIG_HOME"
    unzip -q "$SMOKE_DIR/bundles/whisper-stt@fariszr.com.shell-extension.zip" -d "$SMOKE_EXTENSION"
    # Eval is enabled only in the throwaway copy and private D-Bus session.
    python3 - "$SMOKE_EXTENSION/extension.js" <<'PY'
from pathlib import Path
import sys
path = Path(sys.argv[1])
path.write_text(path.read_text().replace('    enable() {',
    '    enable() {\n        global.context.unsafe_mode = true;'))
PY
    dbus-run-session -- "$0" --session
    exit
fi

gsettings set org.gnome.shell enabled-extensions '["whisper-stt@fariszr.com"]'
gnome-shell --headless --wayland --no-x11 --wayland-display="$WAYLAND_DISPLAY" \
    --virtual-monitor 1280x720 > "$XDG_CONFIG_HOME/shell.log" 2>&1 &
SHELL_PID=$!
trap 'kill "$SHELL_PID" 2>/dev/null || true; cat "$XDG_CONFIG_HOME/shell.log"' EXIT
for attempt in {1..40}; do
    if gnome-extensions info whisper-stt@fariszr.com 2>/dev/null | rg -q 'State: ACTIVE'; then
        break
    fi
    sleep 0.5
done
gnome-extensions info whisper-stt@fariszr.com | rg 'State: ACTIVE'
eval_shell() {
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
        --method org.gnome.Shell.Eval "$1"
}
eval_shell '(async () => {
    const Main = await import("resource:///org/gnome/shell/ui/main.js");
    const base = Main.extensionManager.lookup("whisper-stt@fariszr.com").dir.get_uri();
    const {spawnLineProcess} = await import(`${base}/src/gnome/process.js`);
    const {buildRecordingCommand} = await import(`${base}/src/core/pipelineCommand.js`);
    const {parseLevelLine} = await import(`${base}/src/core/levelParser.js`);
    const {createSpeechDetector} = await import(`${base}/src/core/speechDetector.js`);
    const GLib = (await import("gi://GLib")).default;
    const detector = createSpeechDetector();
    const command = buildRecordingCommand("/dev/null");
    command.splice(command.indexOf("pulsesrc"), 1, "audiotestsrc", "is-live=true");
    const recorder = spawnLineProcess(command, {onStdoutLine: line => {
        const level = parseLevelLine(line);
        if (level !== null) detector.pushLevel(level);
    }});
    try {
        await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            resolve(); return GLib.SOURCE_REMOVE;
        }));
    } finally {
        await recorder.stop();
    }
    return detector.hasSpeech() ? "SHELL_METER_OK" : "SHELL_METER_SILENT";
})()' | rg 'true,.*SHELL_METER_OK'
eval_shell '(async () => {
    const Main = await import("resource:///org/gnome/shell/ui/main.js");
    const base = Main.extensionManager.lookup("whisper-stt@fariszr.com").dir.get_uri();
    const {spawnLineProcess} = await import(`${base}/src/gnome/process.js`);
    const {buildRecordingCommand} = await import(`${base}/src/core/pipelineCommand.js`);
    const {startStreamingUpload} = await import(`${base}/src/gnome/streamingUpload.js`);
    const GLib = (await import("gi://GLib")).default;
    const Soup = (await import("gi://Soup?version=3.0")).default;
    const server = new Soup.Server();
    let received = 0;
    server.add_handler(null, (_server, message) => {
        received = message.get_request_body().length;
        message.set_status(200, null);
        message.set_response("application/json", Soup.MemoryUse.COPY, new TextEncoder().encode(JSON.stringify({text: "ok"})));
    });
    server.listen_local(0, Soup.ServerListenOptions.IPV4_ONLY);
    const path = GLib.build_filenamev([GLib.get_tmp_dir(), `whisper-stt-smoke-${GLib.uuid_string_random()}.ogg`]);
    const command = buildRecordingCommand(path);
    command.splice(command.indexOf("pulsesrc"), 1, "audiotestsrc", "is-live=true");
    const recorder = spawnLineProcess(command);
    const upload = startStreamingUpload(path, {endpoint: `${server.get_uris()[0].to_string()}v1/audio/transcriptions`, model: "whisper-1"}, {mimeType: "audio/ogg"});
    try {
        await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 700, () => {
            resolve(); return GLib.SOURCE_REMOVE;
        }));
        await recorder.stop();
        const result = await upload.finish();
        const size = GLib.file_get_contents(path)[1].length;
        return result.stdout.startsWith(JSON.stringify({text: "ok"})) && received > size && size > 0 ? "SHELL_STREAM_OK" : `SHELL_STREAM_BAD ${received} ${size}`;
    } finally {
        server.disconnect();
        GLib.unlink(path);
    }
})()' | rg 'true,.*SHELL_STREAM_OK'
eval_shell '(async () => { const Main = await import("resource:///org/gnome/shell/ui/main.js"); const e = Main.extensionManager.lookup("whisper-stt@fariszr.com").stateObj; e._overlay.show(); e._overlay.update(0.8); const count = e._overlay._bars.length; const GLib = (await import("gi://GLib")).default; await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => { resolve(); return GLib.SOURCE_REMOVE; })); if (e._overlay._targetLevel !== 0) throw new Error("stale levels must decay"); e._overlay.hide(); return count; })()' | rg "true, '18'"
gjs -m "$ROOT_DIR/tests/prefs-smoke.js" "$SMOKE_EXTENSION"
gnome-extensions disable whisper-stt@fariszr.com
gnome-extensions info whisper-stt@fariszr.com | rg 'State: INACTIVE'
if rg 'JS ERROR|whisper-stt.*(Error|CRITICAL)' "$XDG_CONFIG_HOME/shell.log"; then
    exit 1
fi
echo 'Shell load, recording levels, overlay, preferences and disable passed.'
