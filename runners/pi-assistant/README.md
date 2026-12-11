# Project assistant (Pi)

Repograph's local `assistant@1` program talks to models through Pi's RPC mode. It can read, list, and search project files and propose additions, replacements, or moves to trash. The assistant never directly changes source files; the user previews and applies proposals in Repograph. Read-only mode supports conversations and proposal previews, but not applying changes.

## Local registration

Linux, bubblewrap, Node.js 22+, and Pi 1.8.0 are required. Confirm `pi` works in a terminal; if the provider requires login, run `/login` in Pi first. The Repograph server's `PATH` must include `node` and `pi`. Add the following to `~/.config/repograph/tools.toml`, replacing the paths with actual absolute paths:

```toml
[tools.pi-assistant]
path = "/home/<user>/<Repograph directory>/runners/pi-assistant/assistant.mjs"
points = ["assistant"]
label = "Pi project assistant"
timeout_ms = 120000
writable_state_dirs = ["/home/<user>/.pi/agent"]
```

If `PI_CODING_AGENT_DIR` is set, register its absolute path instead. It must be an existing subdirectory of the home directory and must not overlap the project, Repograph settings, or extension data directories.

- **Use Pi login or global settings:** Keep `writable_state_dirs`. Pi needs to create locks and update credentials in its settings directory. Use writable regular files owned by the current user; do not copy credentials to a temporary directory.
- **Use the assistant's model sources:** Add a source and choose a model in the assistant section of Settings. The assistant and classifier manage their sources and keys separately. Omit `writable_state_dirs` if Pi login and global settings are not needed.

## Images and conversations

- Attach up to 12 PNG, JPEG, WebP, or GIF images per turn. The assistant receives them in order with their numbers and descriptions. If the current model does not support images, the turn is not sent; remove the images or choose an image-capable model in Pi.
- The assistant can directly view project images in these four formats, up to 20 MiB per file. For other formats, attach a preview that Repograph can generate.
- The assistant regularly reports status while waiting, thinking, using tools, retrying, or compacting conversation memory. Retries retract failed fragments, and model corrections replace earlier text with the final version. Answers are marked incomplete at the output limit. When available, usage reports input, output, and cache read/write tokens.
- Each conversation keeps its own Pi session and cache ID. After Pi stops unexpectedly, asking again reopens the saved session without automatically resending the interrupted question. The last 8 KiB of Pi stderr is reserved for server diagnostics and is not sent to the conversation. Within one assistant process the project overview is resent only when it changes; selected items are sent on every turn.

## Security and privacy

- **Sent data:** User input and attachments, Repograph context (such as selected items, zones, key documents, and references), and text or images read by model tools are sent to Pi's selected model provider. Conversations and tool results may be saved in the session directory created by Repograph. Use trusted model endpoints and do not enter or request secrets.
- **Project access:** Default tools have no shell or Git access; the local program sandbox mounts the project read-only. Built-in tools are limited to project text, images, directories, search, and proposals. They reject paths outside the project, symbolic links, `.git`, `.repograph`, and recognizable private keys. Pi does not automatically discover user or project extensions, skills, prompt templates, themes, or `AGENTS.md`. Pi can still write to its granted settings directory. The local sandbox does not restrict model-provider network destinations.
- **Proposals:** Replacements and deletions include the original content's SHA-256. Repograph rejects stale proposals if a file changed after the assistant read it. Each turn's staged files use a separate directory allocated by Repograph and are not written back to the project.

## Model settings and testing

In Repograph Settings, add a model source and choose a model in the assistant section, or choose “Pi default” to use Pi's login and model settings. Thinking effort is configured separately. Settings are stored in `~/.config/repograph/pi-assistant.json` with mode 0600; saved keys are not displayed by the settings UI. The assistant passes only the selected source's key to Pi through an environment variable. After settings change, the next turn restarts Pi and continues the same conversation. Sources must provide an OpenAI-compatible chat completions API. Since selected models' input capabilities are unknown, models chosen through assistant sources currently receive text only.

Sources do not report reasoning capability. Select a thinking effort explicitly to use a reasoning model. If neither an effort nor `PI_ASSISTANT_THINKING` is set, the assistant conservatively treats source models as non-reasoning models so ordinary endpoints do not reject unsupported parameters.

If no assistant model is selected, the assistant uses `PI_ASSISTANT_PROVIDER` and `PI_ASSISTANT_MODEL` from the Repograph server's environment, or Pi's defaults. If no thinking effort is set in Repograph, `PI_ASSISTANT_THINKING` (for example `off`, `low`, `medium`, or `high`) or Pi's default is used. `PI_ASSISTANT_PI` overrides the `pi` executable; `PI_ASSISTANT_SETTINGS` overrides the absolute assistant settings path for local testing.

`PI_ASSISTANT_SILENCE_SEC` sets how many seconds Pi may produce no output during a turn (positive number, default 600). It is not a total turn time limit. On timeout, the answer is aborted; if it does not stop within 5 seconds, Pi is shut down and restarted for the next question.

To load extra Pi extensions explicitly, set `PI_ASSISTANT_EXTENSIONS` to colon-separated absolute paths of installed local extensions. Extensions load after the built-in tools in the listed order; keeping the order stable helps prompt caching. Pi still starts with `--offline` and does not download extensions. Extensions run with Pi's permissions, so specify only trusted extensions.

**Remote conversation compaction (optional; ChatGPT login only):** Install the extension into a local folder, for example `npm install --prefix ~/.local/share/pi-extensions @narumitw/pi-codex-compact`, then set `PI_ASSISTANT_REMOTE_COMPACTION=$HOME/.local/share/pi-extensions/node_modules/@narumitw/pi-codex-compact`. Do not add it to `PI_ASSISTANT_EXTENSIONS`. Only `openai-codex` models signed in with a ChatGPT account load it. When a conversation gets too long, earlier turns are sent to OpenAI and compacted into an encrypted checkpoint that retains more detail than Pi's built-in text summary. Other models, including OpenAI models using API keys, always use Pi's built-in summary. If remote compaction fails (for example, due to a connection failure or backend rejection), Pi immediately falls back to its built-in summary. If compaction can only be cancelled (for example, because a checkpoint is damaged), the conversation uses the built-in summary thereafter and the user is asked to retry the current turn. Delete `<conversation-id>.native-compaction` from the session directory to re-enable remote compaction for that conversation. Do not remove the extension after enabling it or switch a remotely compacted conversation to another model; otherwise only recent messages retain the earlier context.

```sh
node --test runners/pi-assistant/*.test.mjs
```
