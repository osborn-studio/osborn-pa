# 03 User Journey and Use Cases

## Journey A: Save a Web Article

1. User clicks Chrome/Safari clipper or manual `/clip`.
2. Client sends URL and optional extracted content to `/api/knowledge-save`.
3. PA Cloud authenticates, dedupes, extracts, classifies, and creates a canonical record.
4. PA Cloud writes to Obsidian immediately or queues materialization.
5. Client shows saved, queued, or duplicate status with reader deep link.

## Journey B: Save from Telegram or WeChat

1. User sends URL or long text.
2. Bot detects knowledge input and calls `/api/knowledge-save`.
3. PA Cloud returns status and metadata.
4. Bot replies with title, folder, tags, and duplicate or queued status.

## Journey C: Read and Review

1. User opens `/knowledge`.
2. Reader calls `/api/knowledge-list`.
3. User selects an item and loads `/api/knowledge-content`.
4. User marks read, stars, archives, generates digest, translates, or plays TTS.
5. PA Cloud persists state in Supabase and may queue Obsidian updates.

## Journey D: Mac mini Offline

1. PA Cloud cannot reach the Obsidian writer.
2. Save still succeeds as `queued`.
3. `articles_queue` stores the materialization task.
4. Mac mini `scripts/sync-queue.mjs` later writes Markdown into Obsidian.
5. Queue item becomes `synced`.

## Journey E: WeChat Pending Extraction

1. Vercel cannot reliably extract WeChat articles due anti-bot/CAPTCHA.
2. PA Cloud records the article as `wechat-pending`.
3. Mac mini worker uses Playwright to extract content and images.
4. Worker uploads images to Supabase Storage and rewrites Markdown.
5. Obsidian note and `saved_urls` are updated.

## Journey F: Complete or Achieve a Goal on Web

1. User hovers over a goal card on the Life OS board.
2. A completion circle appears in the upper-left corner.
3. An Achieve/archive affordance appears in the upper-right corner when allowed.
4. User clicks complete or achieve.
5. PA Cloud updates the goal status and records the transition.
6. The card leaves the current active column and becomes available in review or
   history.

## Journey G: Dynamic Goal Rollover

1. A scheduled Life OS rollover job runs using Beijing time.
2. Tomorrow goals that reached the day boundary become today goals.
3. This-week goals approaching their due window are surfaced into tomorrow or
   today planning.
4. Monthly, yearly, and lifetime goals remain visible through review and
   decomposition flows rather than being lost in static columns.
5. The user sees a board that reflects the current planning horizon without
   manually moving every card.

## Journey H: Mobile Voice Control

1. User opens Life OS on mobile.
2. Instead of dragging small cards, the user speaks a command such as "把明天的
   牙医改到周五下午" or "今天完成写 PRD".
3. Voice command routes through the same intent parser and Life OS APIs as web
   actions.
4. PA Cloud updates the canonical goal or event.
5. Mobile UI confirms the result and shows the updated state.

## Journey I: Cross-Platform Bot Control

1. User sends a command from Telegram or Feishu.
2. Bot normalizes the message into a Life OS intent.
3. PA Cloud validates and executes the intent through canonical Life OS APIs.
4. Bot replies with the resulting goal, task, event, or review state.
5. Web and mobile reflect the same canonical state.

## Journey J: Desktop Goal-Schedule Split Planning

1. User opens Life OS on a desktop browser.
2. The workspace shows goals and schedule together in a split layout.
3. User drags a goal into an open time slot.
4. PA Cloud creates or links a schedule event to that goal.
5. User marks the goal complete.
6. The linked schedule card automatically shows completed state.
7. Review/history preserves the relationship between the completed goal and the
   time block used to execute it.

## Journey K: Schedule-to-Goal Capture

1. User sees a schedule item that implies a broader goal or action item.
2. User drags the schedule card into the goal panel.
3. PA Cloud creates a linked goal/action item or attaches the event to an
   existing goal.
4. Future updates on either side keep the relationship synchronized.

## Journey L: Secondary Project and Calendar Entry Points

1. User needs project tracking or a standalone calendar view.
2. Entry points remain available near Reader or in the existing navigation.
3. These modules do not interrupt the core Life OS goal-schedule workspace.
4. If the modules mature later, they can be promoted without breaking the main
   workflow.
