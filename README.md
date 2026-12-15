# MCP Review

A local MCP proxy that requires explicit approval of tool definitions and shows manifest changes in a browser dashboard. Wolf Defender provides optional, local prompt-injection findings to help the user review a manifest. The user makes every approval or quarantine decision.

This repository contains the working implementation, its focused tests, synthetic evaluation datasets and the saved experiments used to select Wolf. It excludes the earlier registry-based prototype and local development state.

## What it does

- Collects all pages of `tools/list`, normalizes tool/key order and compares a SHA-256 fingerprint with the last approved baseline.
- Requires review for first-seen and changed manifests. Rejects affected `tools/call` requests until approval.
- Keeps approved baselines and decision history in local SQLite storage.
- Shows readable tool definitions, highlighted differences and advisory findings.
- Supports stdio and Streamable HTTP **upstream** servers. The IDE connects to the proxy through **stdio** in both cases.
- Rechecks HTTP manifests before calls and invalidates approval on tool-list change notifications.

```mermaid
flowchart LR
    IDE[IDE / MCP client] <-->|stdio| P[Proxy]
    P <-->|stdio| S[Local MCP server]
    P <-->|Streamable HTTP| H[Remote MCP server]
    P <-->|Local approval API| A[Approval service]
    U[User in browser] <-->|Review and decision| A
    A <--> DB[(SQLite)]
    A --> W[Local Wolf worker]
    W -->|Advisory findings| A
```

The two upstream branches are alternatives for a configured proxy connection. The Wolf worker does not call MCP tools and does not make approval decisions.

## Requirements

- Node.js **22.13 or later**, with npm. Development and submission tests use Node 24.12 on Windows.
- An MCP-capable IDE/client. Antigravity is the tested integration; other clients need their own configuration.
- For Wolf: Python and the dependencies in `python/requirements.txt`, plus the downloaded model. The recorded environment uses Python 3.14.2 and CPU inference. Compatibility with every Python/OS combination has not been verified.
- Internet access for dependency/model installation. Inference itself uses local files and does not send manifests to an external model API.

The Node approval workflow can run without Python or Wolf. A missing model is shown as unavailable, not as a clean scan. Node's SQLite API may print an experimental-feature warning.

## 1. Install the Node application

Clone this repository and open a terminal in its root directory:

```sh
npm ci
npm run build
npm test
```

`npm test` runs the current proxy/dashboard unit and integration tests. It does not call external MCP services or download models. Tests use temporary databases and loopback fixtures.

## 2. Set up Wolf Defender (optional but recommended for advisory findings)

The model is [patronus-studio/wolf-defender-prompt-injection](https://huggingface.co/patronus-studio/wolf-defender-prompt-injection). The downloader uses the immutable revision recorded in `evaluation/model-lock.wolf.json`, not the latest release. Model files are excluded from Git.

Windows PowerShell:

```powershell
py -3 -m venv evaluation/.venv
evaluation/.venv/Scripts/python.exe -m pip install -r python/requirements.txt
evaluation/.venv/Scripts/python.exe evaluation/download-model.py wolf
```

macOS/Linux shell (commands provided for portability; not a claim of verified OS support):

```sh
python3 -m venv evaluation/.venv
evaluation/.venv/bin/python -m pip install -r python/requirements.txt
evaluation/.venv/bin/python evaluation/download-model.py wolf
```

The default model directory is `evaluation/.models/wolf`. The dashboard finds this directory and the virtual environment automatically. To use a different installation, set these variables **before** starting the dashboard:

```powershell
$env:MCP_GUARD_WOLF_PYTHON = 'C:\absolute\path\to\python.exe'
$env:MCP_GUARD_WOLF_MODEL_DIR = 'C:\absolute\path\to\wolf'
```

On POSIX shells use `export NAME=/absolute/path`. Restart the dashboard after changing model files, dependencies or these variables. The runtime never downloads missing weights automatically. For complete historical detector comparisons, see [evaluation setup](evaluation/README.md); the larger historical dependency freeze is not required for the Node-only proxy.

## 3. Start the dashboard

```sh
npm run dashboard -- --data-dir .local
```

Open the private loopback URL printed in the terminal and keep the terminal running. The default port is 4317; use `--port 4318` if needed. To disable the model explicitly:

```sh
npm run dashboard -- --data-dir .local --no-wolf
```

The proxy and dashboard must use the **same absolute data-directory path**. The relative `.local` above is relative to the terminal's working directory. The service owns its SQLite database and runtime credentials; do not commit or share `.local`. Closing the browser does not approve a review. Restarting the service invalidates active sessions, so reconnect the IDE afterward.

## 4. Try approval and drift without an IDE

With the dashboard running, open a second terminal in the repository root:

```sh
npm run demo -- --data-dir .local
```

The demo uses a harmless local server and a simulated client. In the dashboard:

1. Open the pending review and inspect the tool definition. Calls attempted while pending should be denied.
2. Approve the manifest. The demo should receive the list, make one successful call, and exit.
3. Run the same command again. An unchanged approved manifest should not need another review.
4. Run the changed version:

```sh
npm run demo -- --data-dir .local --changed
```

Inspect the difference and quarantine it. Calls stay blocked and the earlier baseline stays intact. Running the changed demo again creates another opportunity to review it. Do not run multiple demos against the same state directory at once; they share a fixture.

## 5. Connect an IDE (Antigravity first)

1. Build the project and start the dashboard.
2. Open the IDE's MCP settings and its actual JSON configuration. Back up that configuration.
3. Open **Integrations** in the dashboard. Paste the existing configuration, select the server entry and enter its absolute working directory.
4. Preview the generated replacement. It wraps the selected entry with `dist/src/proxy.js` and binds approval to its configuration.
5. Copy the replacement into the IDE configuration. The dashboard does not edit IDE files. Do not leave a duplicate direct server entry enabled.
6. Fully restart/reconnect the IDE server, then approve its manifest in the browser.
7. Open a new chat and request a harmless read-only tool call to confirm the connection.

An example stdio entry is below. Replace **all** example paths and the upstream command with your actual values; JSON paths may use forward slashes on Windows.

```json
{
  "mcpServers": {
    "notes": {
      "command": "node",
      "args": [
        "C:/absolute/mcp-review/dist/src/proxy.js",
        "--data-dir", "C:/absolute/mcp-review/.local",
        "--cwd", "C:/absolute/workspace",
        "--server-id", "notes",
        "--real-cmd", "node",
        "--", "C:/absolute/upstream/server.js"
      ]
    }
  }
}
```

Prefer the configuration generator: it also includes a digest of the original entry. Manual configuration identity does not automatically track changes to inherited environment variables. On Windows, prefer a native executable and arguments over shell command strings.

## 6. Connect a Streamable HTTP server

For a local test, start this fixture in another terminal:

```sh
npm run demo:http -- --sse
```

It exposes `http://127.0.0.1:4320/mcp` and creates `.local/http-demo-manifest.json`. Omit `--sse` to use JSON responses. The fixture is not the official memory server; its `read_graph` returns an empty graph.

Use the generator with an existing `url` or `serverUrl` entry, or configure:

```json
{
  "mcpServers": {
    "http-demo": {
      "command": "node",
      "args": [
        "C:/absolute/mcp-review/dist/src/proxy.js",
        "--data-dir", "C:/absolute/mcp-review/.local",
        "--cwd", "C:/absolute/mcp-review",
        "--server-id", "http-demo",
        "--http-url", "http://127.0.0.1:4320/mcp"
      ]
    }
  }
}
```

Restart the IDE, approve the manifest and request `read_graph`. The fixture prints when the call reaches it. Edit only the description in `.local/http-demo-manifest.json`, save, and request another call. The pre-call check should create a drift review before execution. Quarantine denies access; approval permits the current manifest. If the IDE request times out, reconnect and retry after approval. The proxy does not automatically retry tool calls.

For an external server, replace the URL with its full Streamable HTTP MCP endpoint. Remote endpoints require HTTPS; plain HTTP is limited to loopback. Redirects, URL credentials, query strings and fragments are rejected. Automatic OAuth login/refresh and the older split HTTP+SSE transport are not implemented.

For static authentication, set an environment variable containing a JSON header object (for example, an Authorization header), and pass its **variable name** using `--http-headers-env MCP_REMOTE_HEADERS`. Never put real credentials in the checked-in examples or command arguments. Configured header values affect approval identity but are not saved as plaintext in SQLite.

## What the findings mean

Wolf is advisory. A low score does not approve a manifest; a high score does not prove malicious intent. Quoted security examples caused false alarms in our tests. Category hints come from separate display rules, not model-generated reasoning. Green text indicates additions in the manifest, not exact causal attribution from the model.

Scans run on new reviews in the background. Users can decide while a scan is pending. An unchanged approved baseline does not create another review or scan. Worker failures and resource limits remain visible instead of being labelled clean.

## Scope and limitations

This verifies approval of **observed tool definitions**, not server code or behavior. It does not protect tool outputs, prompts, resources or initialization instructions; sandbox subprocesses; fully validate call arguments against JSON Schema; or undo an already-forwarded call. Quarantine blocks connection access, not necessarily the entire process tree.

Silent stdio changes may remain unseen until rediscovery. HTTP verification and execution are separate operations. Review may outlast an IDE discovery timeout. The dashboard must remain available; service failure denies subsequent calls. The local account, launch configuration and state directory are trusted.

## Tests, results and repository layout

```sh
npm run typecheck
npm test
node evaluation/validate.mjs
npm --prefix evaluation test
node evaluation/verify-evidence.mjs
```

The last command verifies the shipped recorded metrics without loading models or rerunning held-out inference. See [evaluation/README.md](evaluation/README.md) for full reproduction commands, dataset provenance and interpretation. [Architecture and limits](docs/ARCHITECTURE.md) describes implementation decisions. [Submission verification](docs/VERIFICATION.md) records checks on this clean package.

| Directory | Contents |
| --- | --- |
| `src/`, `web/`, `python/` | Active proxy, approval service, dashboard and advisory worker. |
| `scripts/`, `test/` | Harmless demos, model checks and focused implementation tests. |
| `evaluation/` | Synthetic datasets, adapters, frozen model identities, saved results and reproduction tools. |
| `docs/` | Architecture, release verification and third-party attribution. |

Use Ctrl+C to stop manually started dashboard/demo terminals. Restore the original IDE entry to remove the proxy. Keep the state directory private. See [third-party attribution](docs/THIRD_PARTY.md) before redistributing external dependencies or model artifacts.
