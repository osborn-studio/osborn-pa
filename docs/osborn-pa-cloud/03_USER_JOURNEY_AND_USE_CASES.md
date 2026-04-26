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
2. The card reveals four corner affordances: upper-left completion circle,
   lower-left six-dot drag handle, upper-right archive/achievement icon when
   the card is done, and lower-right more menu.
3. User clicks the upper-left completion circle.
4. PA Cloud marks the goal `done`; the card remains visible in its current
   column with a check mark so completion can be confirmed.
5. The upper-right archive/achievement icon appears.
6. User clicks the archive/achievement icon.
7. PA Cloud marks the goal achieved/archived, removes it from active planning,
   and preserves it in review/history.
8. Remaining cards move upward naturally to fill the space.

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

## Journey J: Calendar Skill Direct Planning

1. User opens `/calendar` directly.
2. User switches among day, 3-day, week, and month views.
3. User clicks an empty time slot to create an Event, Agenda item, Task, or
   TimeBlock.
4. User uses the task side panel for Google Tasks-style task capture and date
   assignment.
5. Calendar Skill owns calendar-specific editing, reminders, recurring rules,
   and time-grid behavior.

## Journey K: Goal Skill Direct Planning

1. User opens `/goal` directly.
2. User manages goals, milestones, action items, statuses, archive, and review
   history in an Asana/Trello-style board.
3. Goal Skill owns goal hierarchy, decomposition, completion, achievement, and
   review semantics.
4. Scheduling a goal emits a link intent instead of embedding calendar-specific
   storage rules in the goal board.

## Journey L: Desktop Goal-Schedule Split Planning

1. User opens Life OS on a desktop browser.
2. OSBORN PA Shell shows Calendar Skill and Goal Skill together in a resizable
   split layout or side panel.
3. User drags a goal into an open calendar time slot.
4. PA Cloud creates or links a schedule event to that goal.
5. User can drag a calendar task/event back to a goal to create or attach an
   action item.
6. User marks either side complete.
7. The linked schedule card or goal automatically reflects completion according
   to link rules.
8. Review/history preserves the relationship between the completed goal and the
   time block used to execute it.

## Journey M: Schedule-to-Goal Capture

1. User sees a schedule item that implies a broader goal or action item.
2. User drags the schedule card into the goal panel.
3. PA Cloud creates a linked goal/action item or attaches the event to an
   existing goal.
4. Future updates on either side keep the relationship synchronized.

## Journey N: Secondary Project and Utility Entry Points

1. User needs project tracking or a standalone calendar view.
2. Project tracking, Morning, Reader, daily summary, Knowledge, and small AI
   tools move toward compact top-right or side utility access.
3. These modules do not interrupt the core Life OS goal-schedule workspace.
4. If the modules mature later, they can be promoted without breaking the main
   workflow.

## Journey O: Morning Focus Priority Refresh

1. User opens the morning surface or clicks the Morning Focus refresh/decision
   button.
2. OSBORN PA Shell asks the shared Priority Resolver for active goals across
   today, tomorrow, and this week.
3. The resolver excludes done, archived, cancelled, or deferred records.
4. If no current weekly candidates exist, Morning Focus hides.
5. If candidates exist, the shell shows the strongest one to three priorities,
   ranked first, second, and third.
6. User can jump from a ranked priority into the Goal Skill card or schedule it
   into Calendar Skill through the shell.

## Journey P: Mobile Life OS Navigation

1. User opens Life OS on a phone.
2. The mobile tab bar keeps Goal Board and Schedule visible because both are
   core Life OS skills.
3. The large desktop Workspace tab is hidden because split planning is not yet a
   mobile-native interaction.
4. Voice, simple taps, and direct Goal/Calendar routes handle mobile planning.
5. The same Life OS APIs keep mobile state consistent with desktop and bots.
