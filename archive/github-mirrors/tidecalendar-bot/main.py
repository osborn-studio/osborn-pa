"""OSBORN PA Bot v2.1 — Notion 后端 + Obsidian 同步
后端已从 Google Tasks/Calendar 迁移到 Notion（通过 humaner.me API）
新增：通过 humaner.me /api/obsidian-write 同步摘要/日记/决策到本地 Obsidian vault
"""
import os, json, logging, re, base64, requests as req
from datetime import datetime, timedelta, timezone
import functions_framework

CFG = {
    "TG":       os.environ.get("TELEGRAM_TOKEN", ""),
    "OPENAI":   os.environ.get("OPENAI_API_KEY", ""),
    "GEMINI":   os.environ.get("GEMINI_API_KEY", ""),
    "CHAT":     os.environ.get("AUTHORIZED_CHAT_ID", ""),
    "HM_URL":   os.environ.get("HUMANER_URL", "https://humaner.me"),
    "HM_TOKEN": os.environ.get("HUMANER_INBOX_TOKEN", ""),
}
TZ = timezone(timedelta(hours=8))
log = logging.getLogger("tidebot")
logging.basicConfig(level=logging.INFO)


# ── Telegram ──────────────────────────────────────────────────────────────────
def tg_send(chat_id, text):
    req.post(f"https://api.telegram.org/bot{CFG['TG']}/sendMessage",
             json={"chat_id": chat_id, "text": text, "parse_mode": "Markdown"}, timeout=10)


# ── humaner.me API ────────────────────────────────────────────────────────────
def hm_headers():
    return {"Authorization": f"Bearer {CFG['HM_TOKEN']}", "Content-Type": "application/json"}

def hm_get_goals():
    r = req.get(f"{CFG['HM_URL']}/api/notion-goals", headers=hm_headers(), timeout=15)
    return r.json() if r.ok else []

def hm_add_goal(text, column="today"):
    r = req.post(f"{CFG['HM_URL']}/api/inbox",
                 headers=hm_headers(), json={"text": text, "column": column, "source": "telegram"}, timeout=15)
    return r.ok

def hm_complete_goal(goal_id):
    r = req.patch(f"{CFG['HM_URL']}/api/notion-goals?id={goal_id}",
                  headers=hm_headers(), json={"done": True}, timeout=15)
    return r.ok

def hm_get_schedule(date_str=None):
    date_str = date_str or datetime.now(TZ).strftime("%Y-%m-%d")
    r = req.get(f"{CFG['HM_URL']}/api/notion-schedule?date={date_str}",
                headers=hm_headers(), timeout=15)
    return r.json() if r.ok else []

def hm_add_schedule(title, date_str=None, time_start=None, time_end=None, category="Work"):
    date_str = date_str or datetime.now(TZ).strftime("%Y-%m-%d")
    r = req.post(f"{CFG['HM_URL']}/api/notion-schedule",
                 headers=hm_headers(),
                 json={"title": title, "date": date_str, "timeStart": time_start,
                       "timeEnd": time_end, "category": category}, timeout=15)
    return r.ok


# ── Knowledge Pipeline ────────────────────────────────────────────────────
def hm_knowledge_save(content, type="url", channel="telegram"):
    """调用 /api/knowledge-save"""
    try:
        r = req.post(f"{CFG['HM_URL']}/api/knowledge-save",
                     headers=hm_headers(),
                     json={"type": type, "content": content, "channel": channel},
                     timeout=15)
        return r.json() if r.ok else None
    except Exception as e:
        log.error(f"knowledge_save err: {e}")
        return None

def detect_url(text):
    """检测文字中的 URL"""
    urls = re.findall(r'https?://\S+', text)
    return urls[0] if urls else None

def is_note_clip(text):
    """判断是否为笔记剪藏（>100字符 + 无动作关键词）"""
    if len(text) <= 100:
        return False
    action_keywords = [
        "搞定了","完成了","做完了","添加","日程","目标",
        "今日","明日","待办","摘要","帮助","日记","反思",
        "schedule","event","done","add","summary"
    ]
    return not any(k in text.lower() for k in action_keywords)


# ── Obsidian vault 同步 ─────────────────────────────────────────────────────
def obsidian_write(path, content, mode="append", section=None):
    """Write to Obsidian vault via humaner.me /api/obsidian-write endpoint."""
    try:
        payload = {"path": path, "content": content, "mode": mode}
        if section:
            payload["section"] = section
        r = req.post(f"{CFG['HM_URL']}/api/obsidian-write",
                     headers=hm_headers(), json=payload, timeout=10)
        if not r.ok:
            log.warning(f"Obsidian write failed ({r.status_code}): {r.text[:200]}")
        return r.ok
    except Exception as e:
        log.warning(f"Obsidian write err: {e}")
        return False

def obsidian_daily_path(date=None):
    d = date or datetime.now(TZ)
    return f"01-daily/{d.strftime('%Y-%m-%d')}.md"

def obsidian_sync_summary(summary_text):
    """Write summary to today's daily note under '## Auto-generated Summary'."""
    # Strip Telegram markdown bold markers for clean Obsidian markdown
    clean = summary_text.replace("*", "**")  # Telegram *bold* → Obsidian **bold**
    path = obsidian_daily_path()
    obsidian_write(path, clean, mode="section", section="## Auto-generated Summary")

def obsidian_sync_journal(journal_text):
    """Write journal/reflection to today's daily note under '## Evening Reflection'."""
    path = obsidian_daily_path()
    obsidian_write(path, journal_text, mode="section", section="## Evening Reflection")

def obsidian_log_decision(description):
    """Append a one-line entry to _system/MEMORY.md under '## Recent Updates'."""
    ds = datetime.now(TZ).strftime("%Y-%m-%d")
    line = f"- {ds}: {description}"
    obsidian_write("_system/MEMORY.md", line, mode="append-to-section", section="## Recent Updates")


# ── 工具函数 ──────────────────────────────────────────────────────────────────
_LOC_SFXS = '广场|购物中心|商场|中心|酒店|咖啡厅|咖啡|餐厅|饭店|大厦|大楼|楼|路口|路|街道|街|公司|机场|车站|火车站|地铁站|学校|医院|公园|会议室|门店|店|馆|里|苑|坊|台'
_LOC_RE   = re.compile(rf'(?<!@)(\S{{1,8}}?(?:{_LOC_SFXS}))')
_PPL_RE   = re.compile(r'(?<=[和跟与约见陪请])(\S{1,4}?)(?=碰面|开会|见面|吃饭|喝茶|喝咖啡|聊聊|聊|一起|会面|碰头|谈谈|谈)')

def enrich_title(text):
    r = _PPL_RE.sub(r'&\1', text)
    return _LOC_RE.sub(r'@\1', r)

def classify_category(text):
    tl = text.lower()
    if any(k in tl for k in ["陈振阳","儿子","亲子","振阳","接娃","幼儿园","陪孩子","家庭","家人"]):
        return "Family"
    if any(k in tl for k in ["会议","项目","客户","投资","合同","报告","融资","路演","签约","谈判","见面","汇报","工作"]):
        return "Work"
    return "Event"

def col_label(col):
    return {"today":"今日","tomorrow":"明日","this_week":"本周","next_week":"下周",
            "this_month":"本月","next_month":"下月","this_year":"今年","lifetime":"长期"}.get(col, col)

def today_str():
    return datetime.now(TZ).strftime("%Y-%m-%d")

# ── 简单会话状态（内存级，Cloud Function 实例存活期间有效）─────────────────
# 当 Bot 追问目的后，下一条消息视为目标文本
_pending_purpose = {}  # chat_id → { "event_title": str, "ts": float }


# ── Gemini helpers ────────────────────────────────────────────────────────────
def _gemini_text(prompt, max_tokens=150):
    """Gemini fallback for text generation."""
    if not CFG["GEMINI"]: return None
    try:
        resp = req.post(
            f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={CFG['GEMINI']}",
            json={"contents": [{"parts": [{"text": prompt}]}],
                  "generationConfig": {"maxOutputTokens": max_tokens, "temperature": 0}},
            timeout=15)
        return resp.json()["candidates"][0]["content"]["parts"][0]["text"].strip() if resp.ok else None
    except Exception as e:
        log.warning(f"Gemini text err: {e}"); return None

def _gemini_vision(img_b64, prompt, max_tokens=150):
    """Gemini fallback for image analysis."""
    if not CFG["GEMINI"]: return None
    try:
        resp = req.post(
            f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={CFG['GEMINI']}",
            json={"contents": [{"parts": [
                {"inlineData": {"mimeType": "image/jpeg", "data": img_b64}},
                {"text": prompt}
            ]}], "generationConfig": {"maxOutputTokens": max_tokens}},
            timeout=15)
        return resp.json()["candidates"][0]["content"]["parts"][0]["text"].strip() if resp.ok else None
    except Exception as e:
        log.warning(f"Gemini vision err: {e}"); return None

def _gemini_audio(audio_bytes, language="zh"):
    """Gemini fallback for speech-to-text."""
    if not CFG["GEMINI"]: return None
    try:
        audio_b64 = base64.b64encode(audio_bytes).decode()
        resp = req.post(
            f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={CFG['GEMINI']}",
            json={"contents": [{"parts": [
                {"inlineData": {"mimeType": "audio/ogg", "data": audio_b64}},
                {"text": f"请将这段{language}语音准确转录为文字，只输出转录文本，不要添加任何其他内容。"}
            ]}], "generationConfig": {"maxOutputTokens": 300}},
            timeout=20)
        return resp.json()["candidates"][0]["content"]["parts"][0]["text"].strip() if resp.ok else None
    except Exception as e:
        log.warning(f"Gemini audio err: {e}"); return None


# ── Vision (OpenAI → Gemini) ─────────────────────────────────────────────────
def analyze_image(photo_bytes):
    img_b64 = base64.b64encode(photo_bytes).decode()
    vision_prompt = "分析图片，提取地点用@标记，人名用&标记。只输出一行中文事件标题。无法识别则输出「图片事件」。"
    # Primary: OpenAI
    if CFG["OPENAI"]:
        try:
            resp = req.post("https://api.openai.com/v1/chat/completions",
                json={"model": "gpt-4o-mini", "max_tokens": 150,
                      "messages": [{"role": "user", "content": [
                          {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{img_b64}", "detail": "low"}},
                          {"type": "text", "text": vision_prompt}
                      ]}]},
                headers={"Authorization": f"Bearer {CFG['OPENAI']}"}, timeout=15)
            if resp.ok:
                return enrich_title(resp.json()["choices"][0]["message"]["content"].strip())
        except Exception as e:
            log.warning(f"OpenAI vision err: {e}")
    # Fallback: Gemini
    result = _gemini_vision(img_b64, vision_prompt)
    if result: return enrich_title(result)
    return "📸 图片事件"


# ── STT (Whisper → Gemini) ────────────────────────────────────────────────────
def whisper_transcribe(file_id):
    try:
        fi    = req.get(f"https://api.telegram.org/bot{CFG['TG']}/getFile?file_id={file_id}", timeout=10).json()
        audio = req.get(f"https://api.telegram.org/file/bot{CFG['TG']}/{fi['result']['file_path']}", timeout=15).content
    except Exception as e:
        log.error(f"TG file download err: {e}", exc_info=True); return None
    # Primary: OpenAI Whisper
    if CFG["OPENAI"]:
        try:
            resp = req.post("https://api.openai.com/v1/audio/transcriptions",
                            headers={"Authorization": f"Bearer {CFG['OPENAI']}"},
                            files={"file": ("voice.ogg", audio, "audio/ogg")},
                            data={"model": "whisper-1", "language": "zh"}, timeout=20)
            if resp.ok:
                text = resp.json().get("text", "").strip()
                if text: return text
        except Exception as e:
            log.warning(f"Whisper err: {e}")
    # Fallback: Gemini Audio
    result = _gemini_audio(audio)
    if result: return result
    return None


# ── NLU (OpenAI → Gemini) ─────────────────────────────────────────────────────
def _parse_nlu_json(raw, text):
    """Parse NLU JSON response from any provider."""
    if raw.startswith("```"): raw = re.sub(r"^```\w*\n?|```$", "", raw).strip()
    d = json.loads(raw)
    a, c, t, col = d.get("action","add_goal"), d.get("content",text), d.get("time",""), d.get("column","today") or "today"
    dt = d.get("date","")
    if a == "list_goals":       return ("lg",  {"col": col})
    if a == "add_goal":         return ("add", {"t": c, "col": col})
    if a == "complete_goal":    return ("done",{"k": c})
    if a == "add_schedule":     return ("sch", {"t": c, "time": t, "date": dt})
    if a == "move_to_schedule": return ("mv_sch", {"t": c, "time": t, "date": dt})
    if a == "list_schedule":    return ("ls",  {})
    if a == "summary":          return ("summary", {})
    if a == "help":             return ("help", {})
    return None

def claude_nlu(text):
    nlu_prompt = f"""你是 OSBORN 意图解析器。
用户消息："{text}"
只返回一行 JSON：{{"action":"<动作>","content":"<核心内容>","time":"<HH:MM或空>","date":"<YYYY-MM-DD或空>","column":"<today/tomorrow/this_week/this_month/lifetime或空>"}}
动作说明：
- add_schedule: 用户描述一个有明确时间的事件/会议/约会（直接进日程）
- move_to_schedule: 用户要求把某个已有目标移到日程（"把XX移到日程"、"XX排到周五下午"）
- add_goal: 用户描述一个要达成的目标/任务（默认动作）
- list_goals/complete_goal/list_schedule/summary/help: 其他查询操作
优先匹配 add_schedule 和 move_to_schedule：如果文字包含具体时间+地点+人物，优先识别为 add_schedule。"""
    # Primary: OpenAI
    if CFG["OPENAI"]:
        try:
            resp = req.post("https://api.openai.com/v1/chat/completions",
                json={"model": "gpt-4o-mini", "max_tokens": 100,
                      "messages": [{"role": "system", "content": "只返回JSON，不要其他文字"},
                                   {"role": "user", "content": nlu_prompt}]},
                headers={"Authorization": f"Bearer {CFG['OPENAI']}"}, timeout=10)
            if resp.ok:
                raw = resp.json()["choices"][0]["message"]["content"].strip()
                result = _parse_nlu_json(raw, text)
                if result: return result
        except Exception as e:
            log.warning(f"OpenAI NLU err: {e}")
    # Fallback: Gemini
    gemini_raw = _gemini_text(f"只返回JSON，不要其他文字。\n{nlu_prompt}", max_tokens=100)
    if gemini_raw:
        try:
            result = _parse_nlu_json(gemini_raw, text)
            if result: return result
        except Exception as e:
            log.warning(f"Gemini NLU parse err: {e}")
    return ("add", {"t": text, "col": "today"})


# ── 指令实现 ──────────────────────────────────────────────────────────────────
def cmd_list_goals(col=None):
    goals = [g for g in hm_get_goals() if not g.get("archived")]
    show_cols = [col] if col else ["today", "tomorrow"]
    goals = [g for g in goals if g.get("column") in show_cols]
    if not goals:
        return f"📋 暂无目标\n/add 今日 XXX 来添加"
    by_col = {}
    for g in goals: by_col.setdefault(g["column"], []).append(g)
    lines = []
    for ck in show_cols:
        if ck not in by_col: continue
        undone = [g for g in by_col[ck] if not g["done"]]
        done   = [g for g in by_col[ck] if g["done"]]
        lines.append(f"\n📋 *{col_label(ck)}目标* ({len(undone)} 未完成)")
        for g in undone: lines.append(f"  ⬜ {g['text']}")
        if done: lines.append(f"  ✅ 已完成 {len(done)} 项")
    return "\n".join(lines).strip() or "暂无目标"

def cmd_add_goal(text, column="today"):
    text = enrich_title(text.strip())
    if hm_add_goal(text, column):
        obsidian_log_decision(f"New goal ({col_label(column)}): {text}")
        return f"✅ 已添加到{col_label(column)}：{text}"
    return "❌ 添加失败"

def cmd_complete_goal(keyword):
    goals = [g for g in hm_get_goals() if not g.get("archived")]
    kw = keyword.lower().strip()
    matches = [g for g in goals if kw in g["text"].lower() and not g["done"]]
    if not matches: return f"❌ 未找到匹配「{keyword}」的未完成目标"
    g = matches[0]
    if hm_complete_goal(g["id"]):
        obsidian_log_decision(f"Goal completed: {g['text']}")
        return f"✅ 已完成：{g['text']}"
    return "❌ 标记失败"

def cmd_list_schedule(date_str=None):
    date_str = date_str or today_str()
    events = hm_get_schedule(date_str)
    if not events: return f"📅 {date_str} 暂无日程"
    lines = [f"📅 *{date_str} 日程*\n"]
    for ev in events:
        t = ev.get("timeStart","全天")
        if ev.get("timeEnd"): t += f"–{ev['timeEnd']}"
        icon = {"Work":"💼","Family":"🏠"}.get(ev.get("category","Event"), "📌")
        lines.append(f"  {icon} {t}  {ev['title']}{'  ✓' if ev.get('done') else ''}")
    return "\n".join(lines)

def cmd_add_schedule(title, time_str=None, date_str=None):
    title    = enrich_title(title.strip())
    date_str = date_str or today_str()
    category = classify_category(title)
    start_time = end_time = None
    if time_str:
        m = re.match(r'(\d{1,2}):?(\d{0,2})', time_str.replace("：",":"))
        if m:
            h, mi = int(m.group(1)), int(m.group(2) or 0)
            start_time = f"{h:02d}:{mi:02d}"
            end_time   = f"{min(h+1,23):02d}:{mi:02d}"
    ok = hm_add_schedule(title, date_str, start_time, end_time, category)
    return f"📅 已添加日程（{category}）：{title}{' ' + start_time if start_time else ''}" if ok else "❌ 日程添加失败"

def cmd_move_to_schedule(title, time_str=None, date_str=None):
    """把目标移到日程：创建日程 + 模糊匹配归档原目标 + 追问目的"""
    # 1. 创建日程
    sch_result = cmd_add_schedule(title, time_str, date_str)
    if "失败" in sch_result: return sch_result
    # 2. 尝试归档原目标（模糊匹配）
    goals = hm_get_goals()
    kw = title.lower().strip()
    matches = [g for g in goals if kw[:6] in g["text"].lower() and not g["done"] and not g.get("archived")]
    if matches:
        g = matches[0]
        req.patch(f"{CFG['HM_URL']}/api/notion-goals?id={g['id']}",
                  headers=hm_headers(),
                  json={"archived": True, "archivedAt": today_str()}, timeout=15)
    # 3. 追问目的
    return f"{sch_result}\n\n🎯 *Gilbert，这件事想达到什么目的？*\n直接回复，我会帮你添加为今日目标。\n（不需要可忽略）"

def cmd_summary():
    nb  = datetime.now(TZ)
    ds  = nb.strftime("%Y年%m月%d日")
    wd  = ["一","二","三","四","五","六","日"][nb.weekday()]
    lines = [f"🌸 *OSBORN · 每日摘要*\n📅 {ds} 星期{wd}\n"]
    goals  = [g for g in hm_get_goals() if not g.get("archived")]
    today  = [g for g in goals if g.get("column") == "today"]
    done   = [g for g in today if g["done"]]
    undone = [g for g in today if not g["done"]]
    lines.append(f"📋 *今日目标* — {len(undone)} 未完成 / {len(done)} 已完成")
    for g in undone: lines.append(f"  ⬜ {g['text']}")
    for g in done:   lines.append(f"  ✅ {g['text']}")
    tmr = [g for g in goals if g.get("column") == "tomorrow" and not g["done"]]
    if tmr:
        lines.append(f"\n🌅 *明日目标* — {len(tmr)} 项")
        for g in tmr[:5]: lines.append(f"  ⬜ {g['text']}")
    events = hm_get_schedule()
    if events:
        lines.append(f"\n📅 *今日日程* — {len(events)} 项")
        for ev in events[:5]:
            lines.append(f"  📌 {ev.get('timeStart','全天')}  {ev['title']}")
    rate = round(len(done) / max(len(today),1) * 100)
    lines.append(f"\n💪 完成率: {rate}% {'🎉' if rate >= 80 else '加油！'}")
    summary = "\n".join(lines)
    # Sync to Obsidian daily note (fire-and-forget, don't block Telegram reply)
    obsidian_sync_summary(summary)
    return summary

def cmd_journal(text):
    if not text.strip():
        return "用法：/journal 今天做了什么，感受如何..."
    obsidian_sync_journal(text.strip())
    return f"📝 已写入今日反思\n\n{text.strip()}"


# ── 路由 ──────────────────────────────────────────────────────────────────────
HELP = """🌸 *OSBORN PA Bot v2.1*
后端：Notion + Obsidian（与 humaner.me 实时同步）

*目标管理*
/today — 今日 & 明日目标
/add 今日 XXX — 添加今日目标
/add 明日 XXX — 添加明日目标
/done XXX — 标记完成（模糊匹配）
/summary — 📋 每日摘要

*日程*
/schedule — 今日日程
/event 下午3点客户会议 — 添加日程（自动分类 Work/Event/Family）

*日记*
/journal 今天的感想... — 写入 Obsidian 每日反思

*知识管道*
直接发链接 — 自动提取、分类、存入 Obsidian
/unread — 📚 未读文章统计

直接发文字 / 语音 / 图片均可
自然语言：「CFA搞定了」「今天下午3点开会」「今天有什么」"""

def parse(t):
    t = t.strip()

    # ── URL 检测（优先级最高）──
    url = detect_url(t)
    if url:
        return ("knowledge_url", {"url": url})

    if t.startswith("/"):
        ps = t.split(maxsplit=1); cmd, arg = ps[0].lower(), (ps[1] if len(ps)>1 else "")
        # ── /unread 命令 ──
        if cmd in ["/unread", "/未读"]:
            return ("unread", {"full": len(ps) > 1 and ps[1] == "list"})
        if cmd in ["/start","/help"]:    return ("help",{})
        if cmd in ["/summary","/摘要"]: return ("summary",{})
        if cmd in ["/today","/今日"]:   return ("lg",{"col":None})
        if cmd in ["/tomorrow","/明日"]:return ("lg",{"col":"tomorrow"})
        if cmd in ["/journal","/日记","/反思"]:return ("journal",{"t":arg})
        if cmd in ["/schedule","/日程"]:return ("ls",{})
        if cmd in ["/done","/完成"]:    return ("done",{"k":arg})
        if cmd in ["/add","/添加"]:
            if not arg: return ("hint_add",{})
            if arg.startswith(("明日","明天","tomorrow")):
                return ("add",{"t":arg.split(maxsplit=1)[-1],"col":"tomorrow"})
            for pfx in ["今日 ","今天 "]:
                if arg.startswith(pfx): arg = arg[len(pfx):]
            return ("add",{"t":arg,"col":"today"})
        if cmd in ["/event","/事件"]:
            return ("sch",{"t":arg,"time":""}) if arg else ("hint_event",{})
        return ("unk",{"c":cmd})
    tl = t.lower()

    # ── 中文语音关键字匹配（优先于 Claude NLU，零延迟）──────────────────────
    # 完成（优先匹配，避免"完成了多少"误判）
    for k in ["搞定了","完成了","做完了","已完成","写完了","弄完了","办完了","干完了","结束了"]:
        if k in tl:
            # "完成了吗/多少/几个" 是查询，不是标记完成
            if any(q in tl for q in ["多少","几个","几件","情况","怎样","吗","没有","了吗"]):
                return ("summary",{})
            # "要完成/需要完成" 是目标描述，不是标记完成
            if any(q in tl for q in ["要完成","需要完成","得完成"]):
                break  # fall through to add
            kw = t.replace(k,"").strip().strip("「」""''")
            return ("done",{"k":kw}) if kw else ("summary",{})
    # 摘要/全景
    for k in ["每日摘要","今日摘要","给我摘要","摘要","日报","今天怎么样",
              "总结一下","今天的情况","汇报一下","干了什么",
              "做了什么","完成了多少","完成情况","回顾"]:
        if k in tl: return ("summary",{})
    # "进展/汇报" 后跟动作词时不是查询摘要
    for k in ["进展","汇报"]:
        if k in tl and not any(a in tl for a in ["发给","发送","写","交给","提交"]):
            return ("summary",{})
    # "总结" 单独匹配时排除 "总结报告/总结文档" 等任务描述
    if "总结" in tl and not any(x in tl for x in ["报告","文档","文件","材料","方案"]):
        return ("summary",{})
    # 查看今日目标
    # "待办" 单独出现时才匹配查询，排除 "要完成所有待办" 等任务描述
    _lg_today_keys = ["今日目标","今天目标","今天有什么目标","今天还有几件","还有几件事",
              "还有什么没完成","今天的任务","今天要做什么","今天的目标",
              "还剩几个","有什么要做","待办事项","有哪些事",
              "还有什么事","今天有什么事","今天有几件","多少事",
              "未完成的"]
    for k in _lg_today_keys:
        if k in tl: return ("lg",{"col":None})
    # "待办/未完成" — 排除任务语境
    if ("待办" in tl or "未完成" in tl) and not any(a in tl for a in ["要完成","完成所有","处理完","清空"]):
        return ("lg",{"col":None})
    # 查看后天目标（映射到 tomorrow，因为 DB 没有 day_after_tomorrow 列）
    for k in ["后天有什么","后天有没有","后天目标","后天要做"]:
        if k in tl: return ("lg",{"col":"tomorrow"})
    # 查看本周目标
    for k in ["本周目标","这周目标","这周有什么目标","本周有什么","这周要做什么"]:
        if k in tl: return ("lg",{"col":"this_week"})
    # 查看明日目标
    for k in ["明日目标","明天目标","明天有什么","明天要做什么",
              "明天的目标","明天有几件","明天的安排"]:
        if k in tl: return ("lg",{"col":"tomorrow"})
    # 查看日程
    # 排除含 "纪要/记录/总结" 的（那是任务,不是查日程）
    if not any(x in tl for x in ["纪要","记录","写","准备"]):
        for k in ["今日日程","今天日程","今天的日程","今天有什么安排","今天的安排",
                  "日程安排","日程表","有什么会","开什么会","时间安排",
                  "今天的会","会议安排","有会吗","有没有会","几点开会",
                  "下午有什么安排","上午有什么安排","下午有什么","上午有什么",
                  "周末有什么安排"]:
            if k in tl: return ("ls",{})

    # ── 长文字笔记检测（在 claude_nlu ���前）──
    if is_note_clip(t):
        return ("knowledge_text", {"text": t})

    if len(t) < 2: return ("hint",{})
    return claude_nlu(t)

def handle(text):
    a, p = parse(text)
    try:
        # ── Knowledge Pipeline ──
        if a == "knowledge_url":
            result = hm_knowledge_save(p["url"], type="url")
            if result and result.get("ok"):
                status = result.get("status", "saved")
                if status == "duplicate":
                    return f"📎 这篇文章你之前已经保存过了\n{result.get('title','')}"
                icon = "✅" if status == "saved" else "⚠️"
                tags = ', '.join(result.get('tags', []))
                return f"{icon} 已保存到 {result.get('folder','')}\n📌 {result.get('title','')}\n🏷️ {tags}"
            return "❌ 文章保存失败，请稍后重试"

        if a == "knowledge_text":
            result = hm_knowledge_save(p["text"], type="text")
            if result and result.get("ok"):
                tags = ', '.join(result.get('tags', []))
                return f"✅ 笔记已保存\n📌 {result.get('title','')}\n🏷️ {tags}"
            return "❌ 笔记保存失败"

        if a == "unread":
            try:
                r = req.get(f"{CFG['HM_URL']}/api/knowledge-stats",
                            headers=hm_headers(), timeout=10)
                if r.ok:
                    data = r.json()
                    count = data.get("count", 0)
                    recent = data.get("recent", [])
                    lines = [f"📚 共 {count} 篇文���"]
                    for item in recent[:5]:
                        lines.append(f"  • {item.get('title', '无��题')}")
                    return "\n".join(lines)
            except Exception:
                pass
            return "❌ 查询失败"

        if a == "help":       return HELP
        if a == "hint":       return "试试 /summary 或 /help"
        if a == "hint_add":   return "用法：/add 今日 要做的事"
        if a == "hint_event": return "用法：/event 下午3点客户会议"
        if a == "summary":    return cmd_summary()
        if a == "journal":    return cmd_journal(p.get("t",""))
        if a == "lg":         return cmd_list_goals(p.get("col"))
        if a == "ls":         return cmd_list_schedule(p.get("date"))
        if a == "add":        return cmd_add_goal(p["t"], p.get("col","today"))
        if a == "done":       return cmd_complete_goal(p.get("k","")) if p.get("k") else "用法：/done 关键词"
        if a == "sch":
            t = p.get("t","")
            if not t: return "用法：/event 下午3点客户会议"
            result = cmd_add_schedule(t, p.get("time"), p.get("date"))
            if "失败" not in result:
                result += "\n\n🎯 *Gilbert，这件事想达到什么目的？*\n直接回复，我会帮你添加为今日目标。\n（不需要可忽略）"
            return result
        if a == "mv_sch":
            t = p.get("t","")
            return cmd_move_to_schedule(t, p.get("time"), p.get("date")) if t else "用法：把XX移到日程"
        if a == "unk":        return f"未知指令：{p.get('c')} — /help"
        return "/help"
    except Exception as e:
        log.error(f"Err: {e}", exc_info=True); return f"❌ {str(e)[:120]}"


# ── Cloud Function handlers ───────────────────────────────────────────────────
@functions_framework.http
def webhook(request):
    if request.method == "GET":  return "🌊 TideBot v2.0 OK", 200
    if request.method != "POST": return "", 405
    try:
        data = request.get_json(force=True)
        msg  = data.get("message")
        if not msg: return "ok", 200
        cid = msg["chat"]["id"]
        log.info(f"chat_id={cid}")
        if CFG["CHAT"] and str(cid) != CFG["CHAT"]:
            tg_send(cid, "⛔ 未授权"); return "ok", 200
        text = msg.get("text","")
        if text:
            # 检查是否是对"目的追问"的回复
            import time as _time
            pending = _pending_purpose.pop(str(cid), None)
            if pending and (_time.time() - pending["ts"]) < 300 and not text.startswith("/"):
                # 用户在5分钟内回复了目的 → 添加为今日目标
                result = cmd_add_goal(text, "today")
                tg_send(cid, result)
            else:
                reply = handle(text)
                tg_send(cid, reply)
                # 如果刚触发了 move_to_schedule，标记等待目的回复
                if "想达到什么目的" in reply:
                    _pending_purpose[str(cid)] = {"event_title": text, "ts": _time.time()}
        elif msg.get("photo"):
            try:
                file_id = msg["photo"][-1]["file_id"]
                fi      = req.get(f"https://api.telegram.org/bot{CFG['TG']}/getFile?file_id={file_id}").json()
                photo   = req.get(f"https://api.telegram.org/file/bot{CFG['TG']}/{fi['result']['file_path']}").content
                title   = analyze_image(photo)
                cat     = classify_category(title)
                ok      = hm_add_schedule(title, today_str(), None, None, cat)
                tg_send(cid, f"📸 已创建日程（{cat}）：\n{title}" if ok else "📸 图片识别失败")
            except Exception as e:
                log.error(f"Photo err: {e}", exc_info=True)
                tg_send(cid, "📸 图片识别失败，请用文字描述")
        elif msg.get("voice"):
            tg_send(cid, "🎤 识别中…")
            text = whisper_transcribe(msg["voice"]["file_id"])
            if text:
                tg_send(cid, f"🎤 识别：{text}")
                tg_send(cid, handle(text))
            else:
                tg_send(cid, "❌ 语音识别失败，请重试或改用文字")
        return "ok", 200
    except Exception as e:
        log.error(f"WH err: {e}", exc_info=True); return "", 500

@functions_framework.http
def daily_reminder(request):
    if not CFG["CHAT"]: return "no chat", 400
    try:
        tg_send(int(CFG["CHAT"]), cmd_summary())
        return "ok", 200
    except Exception as e:
        log.error(f"Rem err: {e}", exc_info=True); return "", 500
