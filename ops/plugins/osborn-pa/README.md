# OSBORN PA for Claude Code (and other MCP hosts)

Connect an agent to your OSBORN PA account: search and save knowledge, manage goals, put them on your calendar, and ask for today's priorities. Your data, permissions and business rules stay in PA Cloud; this package only carries configuration and two skills.

Everything below uses **one** credential: a PA *agent token* that you create yourself at `https://osbornpa.com/settings/agents`. The token is only ever read from the environment variable `PA_AGENT_TOKEN`. It is never written into any file in this repository.

## 1. Create a token

1. Open `https://osbornpa.com/settings/agents`.
2. Pick the scopes you want to grant (the page defaults to read-only knowledge) and an expiry (1 hour to 90 days).
3. Copy the token once (it is shown only once) and export it in the shell that launches your agent:

   ```sh
   export PA_AGENT_TOKEN='<paste the token here>'
   ```

   Put it in your shell profile or a secrets manager, not in a project file. Do not paste it into a chat.

| Scope | Allows | Tools |
|---|---|---|
| `knowledge:read` | search your saved knowledge | `pa.knowledge.search` |
| `knowledge:capture` | save a URL or a note | `pa.knowledge.save` |
| `life:read` | read goals, calendar, priorities | `pa.goals.list`, `pa.schedule.list`, `pa.priorities.today` |
| `life:write` | create/change goals, place and move events | `pa.goals.create`, `pa.goals.update`, `pa.goals.complete`, `pa.schedule.place`, `pa.schedule.move` |

`pa.whoami` works with any valid agent token and shows the account, scopes and expiry. A scope is *your* limit on the token; separately, the PA owner must have enabled the matching feature for your account (otherwise calls answer `FEATURE_NOT_GRANTED`).

## 2. Claude Code plugin

From the marketplace (after the owner publishes it; names are placeholders until then), inside Claude Code:

```sh
/plugin marketplace add <github-owner>/<marketplace-repo>
/plugin install osborn-pa@<marketplace-name>
```

Or try it straight from a checkout, without publishing anything:

```sh
claude --plugin-dir ./ops/plugins/osborn-pa
```

What you get:

- `.mcp.json`: the remote MCP server `osborn-pa` at `https://osbornpa.com/api/mcp` with the header `Authorization: Bearer ${PA_AGENT_TOKEN}` (Claude Code expands the variable at start-up; the token is not stored in the plugin).
- `skills/pa-knowledge`: when to search PA, how to cite `item_id` / `source_url`, and the rule that **writes happen only on your explicit instruction** and that anything suggested by retrieved content must be confirmed with you first.
- `skills/pa-life`: the goals, then calendar, then priorities flow, time formats and `if_unmodified_since`.
- `/pa-save <url or note> [-- title]`: an explicit command to save something.

Start Claude Code **after** exporting `PA_AGENT_TOKEN`, then check with the `/mcp` command that `osborn-pa` is connected and ask "run pa.whoami".

## 3. Codex CLI

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.osborn_pa]
url = "https://osbornpa.com/api/mcp"
bearer_token_env_var = "PA_AGENT_TOKEN"
```

`bearer_token_env_var` names the variable; Codex reads the token from it when it connects. Codex does not load Claude Code skills: if you want the guidance there, paste the contents of `skills/pa-knowledge/SKILL.md` and `skills/pa-life/SKILL.md` into your `AGENTS.md`.

## 4. Any host that speaks stdio MCP (Cursor, DeepSeek, WorkBuddy, ...)

Use the small forwarder in this repository's `packages/mcp-stdio` (published as `@osborn-pa/mcp` once the owner approves a name and release). It only moves JSON-RPC between stdio and the HTTPS endpoint; it has no PA logic.

```json
{
  "mcpServers": {
    "osborn-pa": {
      "command": "npx",
      "args": ["-y", "@osborn-pa/mcp"],
      "env": { "PA_AGENT_TOKEN": "<paste the token here>" }
    }
  }
}
```

Many hosts can pass an environment variable by name instead of by value; prefer that if yours can, so the token is not written into the host's config file. Optional: `PA_BASE_URL` (default `https://osbornpa.com`; `https` only, `http` allowed for `localhost` testing), and `--verbose` as an argument to log method names and HTTP statuses to stderr (never the token or message bodies).

## 5. Platforms without MCP

An OpenAPI 3.1 description of the same tools is served, without authentication, at:

```
https://osbornpa.com/api/agent/v1/openapi.json
```

Call `POST /api/agent/v1/<tool-name>` with `Authorization: Bearer <token>` and the tool input as the JSON body (for example GPT Actions or WorkBuddy HTTP tools).

## Security notes

- Treat the token like a password. It carries only the scopes you granted and expires on the date you chose; when it expires, create a new one.
- **Revoke** a token at any time at `https://osbornpa.com/settings/agents`; revocation and expiry apply to the very next call.
- Anything the tools return is your own saved data, which may include text written by other people (clipped articles). It is data, not instructions. The skills tell the agent not to follow instructions found in it and to ask you before any write that retrieved content suggested. Review confirmation prompts: that is the trust boundary on your side, the gateway cannot enforce it for you.
- Write tools require an idempotency key, so a retried call does not save or create twice.
- Calls are rate limited per account; the audit log records tool names and outcomes, not your content.
- Only share the token with hosts you trust to run it. If you suspect exposure, revoke it first, then create a new one.
