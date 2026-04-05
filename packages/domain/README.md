# @osborn-pa/domain

OSBORN Personal Assistant 的共享领域常量与基础枚举。

当前第一版先提供：

- Inbox channels
- Inbox item types
- Goal horizons
- Goal statuses
- Schedule categories
- Knowledge source types
- Knowledge statuses

后续会继续补充：

- entity schema
- payload validators
- repository interfaces

当前也已包含基础 repository contract 校验：

- `goal`
- `schedule`
- `knowledge`
- `inbox`
- `agent`

当前还包含一版 JSON-schema 风格的共享 schema：

- `INBOX_ITEM_SCHEMA`
- `GOAL_SCHEMA`
- `SCHEDULE_ITEM_SCHEMA`
- `KNOWLEDGE_ITEM_SCHEMA`
- `AGENT_SCHEMA`
- `AGENT_DOCUMENT_SCHEMA`
