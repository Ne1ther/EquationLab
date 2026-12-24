# Install the CLI, MCP server or shared Skill

## Set up on macOS

In Equation Lab, click **AI** in the toolbar, then **Set Up Integrations…** (打开接入中心…). In **AI & Agent Integrations** (AI 与 Agent 接入中心), choose the features you need.

1. **CLI** — In **Headless CLI & MCP** (无头 CLI 与 MCP), click **Install CLI** (安装 CLI). The app creates `~/.local/bin/equationlab`. Click **Copy doctor command** (复制自检命令) and run it in Terminal. If **Add to PATH** appears, copy the suggested line into your shell profile and open a new terminal.
2. **MCP** — On the same card, choose **JSON**, **Claude Code** or **Codex CLI**, then click **Copy MCP** (复制配置). Merge the JSON into your client's MCP settings or run the copied `mcp add` command in Terminal. Reconnect the client and call `equationlab_doctor`.
3. **Skill** — Under **AI client Skill** (AI 客户端 Skill), choose your client's card. Click **Install Skill** (安装 Skill) or **Install & link** (安装并链接). If the shared Skill already exists, choose **Link Skill** (链接 Skill) when offered. Select **Ready · Usage** to copy the instructions for a new session. **Install shared Skill** (安装共享 Skill) installs just the shared copy at `~/.agents/skills/equation-lab`.

Let the app manage the CLI shortcut. It records ownership in an extended attribute on the symlink. A manually created link lacks that marker and is protected as a conflict, even if it points to the correct launcher. Leave existing files and links intact. In a conflict, the copied doctor command and MCP configuration use the launcher directly.

After moving the app, click **Refresh** and use **Update shared Skill** or **Update CLI** if offered. The app can stay closed for saved-file work.

## Choose a launcher

| Installation | Command path | Runtime |
| --- | --- | --- |
| Equation Lab for Mac | `/Applications/Equation Lab.app/Contents/Resources/skills/equation-lab/scripts/run` | App's bundled Node |
| Shared Mac Skill | `~/.agents/skills/equation-lab/scripts/run` | Attached App's bundled Node |
| Standalone headless archive | `bin/equationlab` under the extracted directory | System Node 20+ |
| Source checkout | `bin/equationlab` or `skills/equation-lab/scripts/run` | Project Node, `npm ci` dependencies and a built EquationFontMetrics helper |

For a standalone archive, keep the extracted directory intact. Check `platform-support.json` for the renderer. The macOS helper uses installed fonts. The portable package uses MathJax outlines and a WebAssembly rasterizer, with approximate spacing and limited support for system glyphs and MathType extensions. Build from source with `./scripts/package_headless.sh` or `node packaging/build-headless.mjs --portable` using Node 20+, npm and tar.

For the standalone archive on a POSIX shell, add the extracted `bin` directory to PATH. Check the selected launcher before working on a document.

```sh
equationlab doctor
equationlab validate --latex 'x^2'
```

On Windows invoke Node directly, e.g. `node "C:\Tools\EquationLab\bin\equationlab" doctor`. Check `cliPath`, `version`, `runtime`, `engineReady` and `renderer`. A fallback renderer can use different glyphs and metrics. `skillInstalled` checks the shared user location. `wordLiveBridge.connected` can be false during normal headless work.

## Local fonts on macOS

Equation Lab does not bundle or distribute commercial fonts. You can import Windows Symbol, MT Extra and Euclid from your own licensed Windows or MathType installation for use in the macOS renderer without adding them to Font Book.

```sh
equationlab fonts status
equationlab fonts import "/path/to/symbol.ttf" "/path/to/MathType Fonts"
equationlab doctor
equationlab render --no-user-fonts --latex '\int x' --out fallback.svg
```

`fonts import` copies individual files or the top-level `.ttf`, `.otf` and `.ttc` files in a folder. Imported fonts are enabled by default. Check `doctor` → `userFonts` for the setting, active state, folder, file count and detected groups. Use `--no-user-fonts` on a single command such as `doctor`, `render`, `create`, `edit` or `format` to leave the saved setting unchanged.

| Command | Effect |
| --- | --- |
| `equationlab fonts disable` | Stop using imported fonts and keep their files. |
| `equationlab fonts enable` | Resume using imported fonts. |
| `equationlab fonts clear` | Delete the font copies in the local folder. Check `fonts status` first. |

## Connect a stdio MCP client

Launch `equationlab mcp` as a child process. Give the client an absolute executable path, since GUI apps may have a different PATH. Replace the sample path with the launcher above. Use the format your client accepts.

```json
{
  "mcpServers": {
    "equation-lab": {
      "command": "/Users/yourname/.local/bin/equationlab",
      "args": ["mcp"]
    }
  }
}
```

```toml
[mcp_servers.equation-lab]
command = "/Users/yourname/.local/bin/equationlab"
args = ["mcp"]
```

For a standalone install you can set `command` to the absolute Node executable and `args` to `["/absolute/path/to/bin/equationlab", "mcp"]`. Pass paths with spaces as one argument. Keep stdout exclusively for JSON-RPC. The server waits for the client to initialize it. It accepts newline JSON and Content-Length frames with protocol versions `2024-11-05`, `2025-03-26` and `2025-06-18`.

Reconnect, list tools and call `equationlab_doctor` with `{}`. Try `equationlab_validate_formula` with `{"latex":"x^2"}`. If connection fails, run the configured executable with `doctor` in place of `mcp` and inspect stderr. No network listener or Word session is required for these tools.

## Make the Skill discoverable

| Client | Skill location | Setup |
| --- | --- | --- |
| Codex | `~/.agents/skills/equation-lab` | Start a new session and mention `$equation-lab`. |
| Claude Code | `~/.claude/skills/equation-lab` | Link from the Claude Code card. For a custom `CLAUDE_CONFIG_DIR`, use that profile's skills directory. |
| Antigravity / agy | `~/.gemini/config/skills/equation-lab` | Use the Antigravity card and reload skills or start a new session. |
| DeepSeek Harness | `~/.agents/skills/equation-lab` | For custom roots, add the shared skills directory to `customSkillDirs`. |
| WorkBuddy | `~/.workbuddy/skills/equation-lab` | Use the WorkBuddy card and start a new session. |

For another client, link only the `equation-lab` directory into that client's skills directory. A standalone installation can link its entire `skills/equation-lab` directory so the launcher still finds its engine. Use **Other clients → Export Folder…** in the Mac App if a physical copy is required. Keep separately managed copies intact.
