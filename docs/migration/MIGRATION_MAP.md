# Legacy To Monorepo Migration Map

版本：v1  
日期：2026-04-04

## Active Source Mapping

| Legacy Path | Target Path | Mode |
|---|---|---|
| `/Users/osborn/Developer/ClaudeCode/01_active/tidecalendar-web` | `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/web` | sync first |
| `/Users/osborn/Developer/ClaudeCode/01_active/tidecalendar-bot` | `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/bot-telegram` | sync first |
| `/Users/osborn/Developer/ClaudeCode/01_active/osborn-clipper` | `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-chrome` | sync later |
| `/Users/osborn/Developer/ClaudeCode/01_active/osborn-clipper-safari` | `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-safari` | sync later |
| `/Users/osborn/Developer/ClaudeCode/01_active/packages/domain` | `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/packages/domain` | sync first |
| `/Users/osborn/Developer/ClaudeCode/01_active/packages/sdk` | `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/packages/sdk` | sync first |
| `/Users/osborn/Developer/ClaudeCode/01_active/tidecalendar-skill` | `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/archive/skill-prototype` | archive |
| `/Users/osborn/Developer/ClaudeCode/01_active/_github_mirrors` | `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/archive/github-mirrors` | archive |

## Notes

- `prompt-kit` is reserved as a future extracted package from `understand-prompt` / `understand-rules`.
- `osborn-portal` is not yet mapped into the target monorepo because its product role still needs explicit disposition.
- unrelated sibling products under `01_active` are intentionally excluded from this monorepo target.
