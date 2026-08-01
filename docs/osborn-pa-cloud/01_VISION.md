# 01 Vision

OSBORN PA Cloud is the personal command center at `osbornpa.com`. It combines
Life OS workflows with a canonical knowledge pipeline and prepares a clean
boundary for a future detachable Brain module.

## Product Direction

The system should evolve into three layers:

1. Capture clients: Safari, Chrome, Telegram, WeChat/OpenClaw, manual clipper,
   bookmarklet, and voice entry.
2. PA Cloud canonical layer: ingest, canonical IDs, dedupe, summaries, tags,
   history, sync contracts, and reader actions.
3. Local PKM materialization layer: durable Markdown and attachments in the
   local Obsidian vault, compatible with future llm-wiki style memory.

## North Star

OSBORN PA Cloud should let the user capture, read, review, and act on knowledge
without losing provenance or local ownership.

Life OS should become the user's personal planning operating system. It should
support independent Calendar and Goal skills, then combine them inside OSBORN PA
Shell into a PlanWay-style planning workspace where strategy, goals, agendas,
events, tasks, and review loops stay synchronized.

Morning Focus should be the daily activation point for Life OS. It should scan
the active goal pool across today, tomorrow, and this week, then surface the one
to three most important priorities at the moment the user asks for them. This
keeps the morning ritual valuable without making it a disconnected module.

## Design Principle

The browser is not the vault. The clipper is not the database. PA Cloud is the
canonical memory authority; Obsidian is the durable local knowledge surface.

Calendar is not merely a goal projection. Goal management is not merely a
calendar task list. Calendar Skill should compete with Google Calendar quality;
Goal Skill should compete with Asana/Trello-style goal execution; OSBORN PA
Shell should make the relationship between the two feel native.

Mobile should keep the independent Goal Board and Schedule visible, but should
not force the large desktop Workspace onto a small screen. Consistency belongs
in contracts and state, while layout can differ by terminal.

## Future Boundary

The future OSBORN Brain / Osbone module should attach through stable APIs, not
by reaching into implementation details. PA Cloud should expose Brain Adapter
contracts for reader entries, knowledge store, memory materialization, and
review queues.
