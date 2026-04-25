# 01 Vision

OSBORN PA Cloud is the personal command center at `humaner.me`. It combines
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

## Design Principle

The browser is not the vault. The clipper is not the database. PA Cloud is the
canonical memory authority; Obsidian is the durable local knowledge surface.

## Future Boundary

The future OSBORN Brain / Osbone module should attach through stable APIs, not
by reaching into implementation details. PA Cloud should expose Brain Adapter
contracts for reader entries, knowledge store, memory materialization, and
review queues.
