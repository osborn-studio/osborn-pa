"""OSBORN PA Bot v2.1 — Notion 后端 + Obsidian 同步
后端已从 Google Tasks/Calendar 迁移到 Notion（通过 osbornpa.com API）
新增：通过 osbornpa.com /api/obsidian-write 同步摘要/日记/决策到本地 Obsidian vault
"""
import os, json, logging, re, base64, requests as req
from datetime import datetime, timedelta, timezone
from pathlib import Path
import functions_framework

CFG = {
    "TG":       os.environ.get("TELEGRAM_TOKEN", ""),
    "OPENAI":   os.environ.get("OPENAI_API_KEY", ""),
    "GEMINI":   os.environ.get("GEMINI_API_KEY", ""),
    "CHAT":     os.environ.get("AUTHORIZED_CHAT_ID", ""),
    "HM_URL":   os.environ.get("OSBORN_PA_URL") or os.environ.get("HUMANER_URL", "https://osbornpa.com"),
    "HM_TOKEN": os.environ.get("OSBORN_PA_INTEGRATION_TOKEN") or os.environ.get("HUMANER_INTEGRATION_TOKEN") or os.environ.get("HUMANER_INBOX_TOKEN", ""),
}
TZ = timezone(timedelta(hours=8))
log = logging.getLogger("tidebot")
logging.basicConfig(level=logging.INFO)

def resolve_contracts_path(current_file=__file__):
    here = Path(current_file).resolve()
    for base in (here.parent, *here.parents):
        candidate = base / "packages" / "domain" / "generated" / "contracts.json"
        if candidate.exists():
            return candidate
    return here.parent / "packages" / "domain" / "generated" / "contracts.json"

CONTRACTS_PATH = resolve_contracts_path()

DEFAULT_SHARED_CONTRACTS = {
    "knowledge_channel_aliases": {
        "telegram": "telegram",
        "wechat": "wechat",
        "discord": "discord",
        "chrome-clipper": "chrome_clipper",
        "chrome_clipper": "chrome_clipper",
        "safari-clipper": "safari_clipper",
        "safari_clipper": "safari_clipper",
        "mobile-clip": "mobile_clip",
        "mobile_clip": "mobile_clip",
        "webhook": "webhook",
        "manual": "manual",
    },
    "goal_horizons": [
        "today", "tomorrow", "this_week", "next_week",
        "this_month", "next_month", "this_year", "lifetime",
    ],
    "schedule_categories": [
        "work", "family", "event", "health", "travel", "other",
    ],
    "schedule_category_aliases": {
        "Work": "work",
        "work": "work",
        "Family": "family",
        "family": "family",
        "Event": "event",
        "event": "event",
        "Health": "health",
        "health": "health",
        "Travel": "travel",
        "travel": "travel",
        "Other": "other",
        "other": "other",
    },
    "understand_intent_types": [
        "schedule", "goal", "update", "delete", "query", "correction", "unknown",
    ],
    "understand_action_types": [
        "创建日程", "创建目标", "查询日程", "查询目标",
        "更新", "更新-待选择", "删除", "删除-待选择",
        "纠正", "无法识别",
    ],
    "understand_response_statuses": ["success", "error"],
}

def load_shared_contracts():
    try:
        with CONTRACTS_PATH.open("r", encoding="utf-8") as f:
            payload = json.load(f)
        if not isinstance(payload, dict):
            raise ValueError("contracts payload must be an object")
        return payload
    except Exception as e:
        log.warning(f"shared contracts fallback: {e}")
        return DEFAULT_SHARED_CONTRACTS

SHARED_CONTRACTS = load_shared_contracts()
KNOWLEDGE_CHANNEL_ALIASES = SHARED_CONTRACTS["knowledge_channel_aliases"]
GOAL_HORIZONS = set(SHARED_CONTRACTS["goal_horizons"])
SCHEDULE_CATEGORIES = set(SHARED_CONTRACTS["schedule_categories"])
SCHEDULE_CATEGORY_ALIASES = SHARED_CONTRACTS["schedule_category_aliases"]
UNDERSTAND_INTENT_TYPES = set(SHARED_CONTRACTS["understand_intent_types"])
UNDERSTAND_ACTION_TYPES = set(SHARED_CONTRACTS["understand_action_types"])
UNDERSTAND_RESPONSE_STATUSES = set(SHARED_CONTRACTS["understand_response_statuses"])


# ── Telegram ──────────────────────────────────────────────────────────────────
def tg_send(chat_id, text):
    req.post(f"https://api.telegram.org/bot{CFG['TG']}/sendMessage",
             json={"chat_id": chat_id, "text": text, "parse_mode": "Markdown"}, timeout=10)


# ── osbornpa.com API ────────────────────────────────────────────────────────────
def hm_headers():
    return {"Authorization": f"Bearer {CFG['HM_TOKEN']}", "Content-Type": "application/json"}

def normalize_knowledge_channel(channel):
    if isinstance(channel, str):
        normalized = channel.strip()
    else:
        normalized = "telegram"
    return KNOWLEDGE_CHANNEL_ALIASES.get(normalized or "telegram", "telegram")

def normalize_schedule_category(category):
    if isinstance(category, str):
        normalized = SCHEDULE_CATEGORY_ALIASES.get(category.strip(), category.strip().lower())
    else:
        normalized = "work"
    return normalized if normalized in SCHEDULE_CATEGORIES else "work"

def display_schedule_category(category):
    normalized = normalize_schedule_category(category)
    return {
        "work": "Work",
        "family": "Family",
        "event": "Event",
        "health": "Health",
        "travel": "Travel",
        "other": "Other",
    }.get(normalized, "Work")

def build_knowledge_payload(content, type="url", channel="telegram", extracted=None):
    payload = {
        "type": type,
        "content": content.strip() if isinstance(content, str) else content,
        "channel": normalize_knowledge_channel(channel),
    }
    if extracted:
        cleaned = {}
        title = extracted.get("title") if isinstance(extracted, dict) else None
        body = extracted.get("content") if isinstance(extracted, dict) else None
        if isinstance(title, str) and title.strip():
            cleaned["title"] = title.strip()
        if isinstance(body, str) and body.strip():
            cleaned["content"] = body.strip()
        if cleaned:
            payload["extracted"] = cleaned
    return payload

def build_goal_payload(text, column="today", source="telegram", sender_date=None, sender_tz=None):
    normalized_column = column if column in GOAL_HORIZONS else "today"
    payload = {
        "text": text.strip() if isinstance(text, str) else text,
        "column": normalized_column,
        "source": source or "telegram",
    }
    if sender_date:
        payload["senderDate"] = sender_date
    if sender_tz:
        payload["senderTz"] = sender_tz
    return payload

def build_schedule_payload(title, date_str=None, time_start=None, time_end=None, category="work", notes=""):
    normalized_category = normalize_schedule_category(category)
    payload = {
        "title": title.strip() if isinstance(title, str) else title,
        "date": date_str or datetime.now(TZ).strftime("%Y-%m-%d"),
        "timeStart": time_start,
        "timeEnd": time_end,
        "category": normalized_category,
    }
    if isinstance(notes, str) and notes.strip():
        payload["notes"] = notes.strip()
    return payload

def build_understand_request_payload(input_text, input_type="text", context=None, dry_run=False):
    payload = {
        "input": input_text.strip() if isinstance(input_text, str) else input_text,
        "input_type": input_type.strip() if isinstance(input_type, str) and input_type.strip() else "text",
    }
    if context and isinstance(context, dict):
        payload["context"] = context
    if dry_run is True:
        payload["dry_run"] = True
    return payload

def normalize_understand_response_payload(payload):
    if not isinstance(payload, dict):
        return None

    status = payload.get("status")
    action_taken = payload.get("action_taken")
    details = payload.get("details") if isinstance(payload.get("details"), dict) else {}
    details_type = details.get("type")

    if status not in UNDERSTAND_RESPONSE_STATUSES:
        return None
    if action_taken not in UNDERSTAND_ACTION_TYPES:
        return None
    if details_type not in UNDERSTAND_INTENT_TYPES:
        return None

    normalized = {
        "status": status,
        "action_taken": action_taken,
        "summary": str(payload.get("summary", "")).strip(),
        "reply_text": str(payload.get("reply_text", "")).strip(),
        "details": {**details, "type": details_type},
    }
    if isinstance(payload.get("page_id"), str) and payload["page_id"].strip():
        normalized["page_id"] = payload["page_id"].strip()
    if isinstance(payload.get("schedules"), list):
        normalized["schedules"] = payload["schedules"]
    if isinstance(payload.get("goals"), list):
        normalized["goals"] = payload["goals"]
    if isinstance(payload.get("error"), str) and payload["error"].strip():
        normalized["error"] = payload["error"].strip()
    return normalized

def hm_understand(input_text, chat_id=None, dry_run=False):
    """Call the shared /api/understand contract and return normalized response."""
    try:
        payload = build_understand_request_payload(
            input_text,
            context={"chat_id": chat_id} if chat_id else None,
            dry_run=dry_run,
        )
        response = req.post(
            f"{CFG['HM_URL']}/api/understand",
            headers=hm_headers(),
            json=payload,
            timeout=20,
        )
        if not response.ok:
            return None
        return normalize_understand_response_payload(response.json())
    except Exception as e:
        log.warning(f"understand err: {e}")
        return None

def hm_life_command(action, resource, target_id=None, data=None, query=None):
    payload = {
        "version": 1,
        "source": "telegram",
        "action": action,
        "resource": resource,
        "data": data or {},
        "query": query or {},
    }
    if target_id:
        payload["targetId"] = target_id
    try:
        response = req.post(
            f"{CFG['HM_URL']}/api/life/commands",
            headers=hm_headers(),
            json=payload,
            timeout=20,
        )
        if not response.ok:
            log.warning(f"life command failed ({response.status_code}): {response.text[:200]}")
            return None
        body = response.json()
        return body.get("result") if body.get("ok") else None
    except Exception as e:
        log.warning(f"life command err: {e}")
        return None

def hm_get_goals():
    result = hm_life_command("query", "goal")
    return result if isinstance(result, list) else []

def hm_add_goal(text, column="today"):
    payload = build_goal_payload(text, column=column, source="telegram")
    return hm_life_command("create", "goal", data=payload) is not None

def hm_complete_goal(goal_id):
    return hm_life_command("complete", "goal", target_id=goal_id) is not None

def hm_get_schedule(date_str=None):
    date_str = date_str or datetime.now(TZ).strftime("%Y-%m-%d")
    result = hm_life_command("query", "calendar", query={"date": date_str})
    return result if isinstance(result, list) else []

def hm_add_schedule(title, date_str=None, time_start=None, time_end=None, category="work"):
    payload = build_schedule_payload(title, date_str=date_str, time_start=time_start, time_end=time_end, category=category)
    return hm_life_command("create", "calendar", data=payload) is not None


# ── Knowledge Pipeline ────────────────────────────────────────────────────
def hm_knowledge_save(content, type="url", channel="telegram", extracted=None):
    """调用 /api/knowledge-save"""
    try:
        payload = build_knowledge_payload(content, type=type, channel=channel, extracted=extracted)
        r = req.post(f"{CFG['HM_URL']}/api/knowledge-save",
                     headers=hm_headers(),
                     json=payload,
                     timeout=15)
        return r.json() if r.ok else None
    except Exception as e:
        log.error(f"knowledge_save err: {e}")
        return None

def detect_url(text):
    """检测文字中的 URL"""
    urls = re.findall(r'https?://\S+', text)
    return urls[0] if urls else None

def extract_url_from_entities(msg):
    """从 Telegram message entities 中提取 URL（处理 text_link 和 url 类型）"""
    text = msg.get("text", "") or msg.get("caption", "") or ""
    entities = msg.get("entities", []) or msg.get("caption_entities", []) or []
    for ent in entities:
        if ent.get("type") == "url":
            # URL 直接出现在文本中
            offset, length = ent["offset"], ent["length"]
            url = text[offset:offset+length]
            if url: return url
        elif ent.get("type") == "text_link":
            # 超链接（文本显示不同于实际URL）
            url = ent.get("url", "")
            if url: return url
    return None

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
    """Write to Obsidian vault via osbornpa.com /api/obsidian-write endpoint."""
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
        return "family"
    if any(k in tl for k in ["会议","项目","客户","投资","合同","报告","融资","路演","签约","谈判","见面","汇报","工作"]):
        return "work"
    return "event"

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
        normalized_category = normalize_schedule_category(ev.get("category", "event"))
        icon = {"work":"💼","family":"🏠"}.get(normalized_category, "📌")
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
    category_label = display_schedule_category(category)
    return f"📅 已添加日程（{category_label}）：{title}{' ' + start_time if start_time else ''}" if ok else "❌ 日程添加失败"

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
        hm_life_command("update", "goal", target_id=g["id"], data={"archived": True, "archivedAt": today_str()})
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
    hm_life_command("review", "goal", data={
        "period": "day",
        "periodStart": today_str(),
        "generatedSummary": summary,
    })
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
后端：Notion + Obsidian（与 osbornpa.com 实时同步）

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
    return ("understand", {"input": t})

def handle_url_message(cid, url):
    """处理从任何消息类型中提取到的 URL → 知识管道"""
    result = hm_knowledge_save(url, type="url")
    if result and result.get("ok"):
        status = result.get("status", "saved")
        if status == "duplicate":
            return f"📎 这篇文章你之前已经保存过了\n{result.get('title','')}"
        icon = "✅" if status == "saved" else "⚠️"
        tags = ', '.join(result.get('tags', []))
        return f"{icon} 已保存到 {result.get('folder','')}\n📌 {result.get('title','')}\n🏷️ {tags}"
    return "❌ 链接保存失败，请稍后重试"


def handle_nlu_action(action, payload):
    if action == "help":       return HELP
    if action == "hint":       return "试试 /summary 或 /help"
    if action == "hint_add":   return "用法：/add 今日 要做的事"
    if action == "hint_event": return "用法：/event 下午3点客户会议"
    if action == "summary":    return cmd_summary()
    if action == "journal":    return cmd_journal(payload.get("t",""))
    if action == "lg":         return cmd_list_goals(payload.get("col"))
    if action == "ls":         return cmd_list_schedule(payload.get("date"))
    if action == "add":        return cmd_add_goal(payload["t"], payload.get("col","today"))
    if action == "done":       return cmd_complete_goal(payload.get("k","")) if payload.get("k") else "用法：/done 关键词"
    if action == "sch":
        title = payload.get("t","")
        if not title:
            return "用法：/event 下午3点客户会议"
        result = cmd_add_schedule(title, payload.get("time"), payload.get("date"))
        if "失败" not in result:
            result += "\n\n🎯 *Gilbert，这件事想达到什么目的？*\n直接回复，我会帮你添加为今日目标。\n（不需要可忽略）"
        return result
    if action == "mv_sch":
        title = payload.get("t","")
        return cmd_move_to_schedule(title, payload.get("time"), payload.get("date")) if title else "用法：把XX移到日程"
    if action == "unk":        return f"未知指令：{payload.get('c')} — /help"
    return "/help"


def fallback_understand_to_local_nlu(text):
    action, payload = claude_nlu(text)
    return handle_nlu_action(action, payload)


def handle(text, chat_id=None):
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
        if a == "understand":
            result = hm_understand(p["input"], chat_id=str(chat_id) if chat_id is not None else None)
            if result and result.get("reply_text"):
                return result["reply_text"]
            return fallback_understand_to_local_nlu(p["input"])

        return handle_nlu_action(a, p)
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
        # ── 优先从所有消息类型中提取 URL（处理 X.com 等社交分享）──
        # X app 分享到 Telegram 的格式多样：
        #   1. 纯文本消息含 URL
        #   2. 视频/动画消息 + caption 含 URL
        #   3. 图片消息 + caption 含 URL
        #   4. text_link entity（显示文字≠实际URL）
        text = msg.get("text", "") or ""
        caption = msg.get("caption", "") or ""
        all_text = text or caption

        # 调试：记录收到的消息结构
        msg_keys = [k for k in msg.keys() if k not in ("from", "chat", "date", "message_id")]
        log.info(f"msg keys={msg_keys} text='{text[:80]}' caption='{caption[:80]}'")

        # 从 entities/caption_entities 提取 URL（最可靠）
        entity_url = extract_url_from_entities(msg)
        # 从文本/caption 正则提取 URL
        text_url = detect_url(all_text)
        # 取最佳 URL
        found_url = entity_url or text_url
        log.info(f"URL detection: entity={entity_url} text={text_url} final={found_url}")

        if found_url:
            # URL 消息 → 走知识管道（X.com, YouTube, 任何链接）
            log.info(f"Saving URL to knowledge pipeline: {found_url}")
            reply = handle_url_message(cid, found_url)
            log.info(f"Knowledge save result: {reply[:100]}")
            tg_send(cid, reply)
        elif text:
            # 纯文字消息（无 URL）
            import time as _time
            pending = _pending_purpose.pop(str(cid), None)
            if pending and (_time.time() - pending["ts"]) < 300 and not text.startswith("/"):
                result = cmd_add_goal(text, "today")
                tg_send(cid, result)
            else:
                reply = handle(text, chat_id=cid)
                tg_send(cid, reply)
                if "想达到什么目的" in reply:
                    _pending_purpose[str(cid)] = {"event_title": text, "ts": _time.time()}
        elif msg.get("photo") and not caption:
            # 纯图片（无 caption/URL）→ 日程创建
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
                tg_send(cid, handle(text, chat_id=cid))
            else:
                tg_send(cid, "❌ 语音识别失败，请重试或改用文字")
        elif msg.get("video") or msg.get("animation") or msg.get("document"):
            # 视频/GIF/文档消息没有 URL → 提示用分享链接
            tg_send(cid, "📎 收到媒体文件，但没有检测到链接。\n💡 请直接分享帖子链接（从 X/Twitter 的「复制链接」或「分享」按钮）")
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
