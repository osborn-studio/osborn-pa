"""Knowledge Pipeline bot-side tests (BT-01 to BT-06)"""
import os, sys
from unittest.mock import Mock, patch
# Stub env vars before importing main
os.environ.setdefault("TELEGRAM_TOKEN", "test")
os.environ.setdefault("OPENAI_API_KEY", "test")
os.environ.setdefault("AUTHORIZED_CHAT_ID", "123")
os.environ.setdefault("OSBORN_PA_URL", "https://osbornpa.com")
os.environ.setdefault("HUMANER_URL", "https://osbornpa.com")
os.environ.setdefault("HUMANER_INBOX_TOKEN", "test")

from main import (
    CONTRACTS_PATH,
    SHARED_CONTRACTS,
    resolve_contracts_path,
    parse,
    detect_url,
    is_note_clip,
    normalize_knowledge_channel,
    normalize_schedule_category,
    build_knowledge_payload,
    build_goal_payload,
    build_schedule_payload,
    build_understand_request_payload,
    hm_understand,
    handle,
    normalize_understand_response_payload,
)


def test_bt01_pure_url():
    """BT-01: 纯 URL 消息 → 识别为 knowledge_url"""
    a, p = parse("https://example.com/article")
    assert a == "knowledge_url"
    assert p["url"] == "https://example.com/article"


def test_bt02_url_mixed_text():
    """BT-02: URL 混合文字 → 识别为 knowledge_url（提取 URL）"""
    a, p = parse("看看这个 https://example.com/good-read 很不错")
    assert a == "knowledge_url"
    assert p["url"] == "https://example.com/good-read"


def test_bt03_short_text_not_knowledge():
    """BT-03: 非 URL 短文字 → 不识别为知识管道"""
    a, p = parse("今天天气不错")
    assert a != "knowledge_url"
    assert a != "knowledge_text"


def test_bt04_long_text_note_clip():
    """BT-04: >100 字符 + 无动作词 → 识别为 knowledge_text"""
    long_text = "人工智能在医疗领域的应用越来越广泛，从影像诊断到药物研发，再到个性化治疗方案的制定。这些技术正在改变传统医疗行业的运作方式，为患者带来更好的诊疗体验和治疗效果。未来几年AI在医疗领域的投入将持续增长，预计到2030年市场规模将达到数千亿美元。"
    assert len(long_text) > 100
    a, p = parse(long_text)
    assert a == "knowledge_text"
    assert p["text"] == long_text


def test_bt05_long_text_with_action_word():
    """BT-05: >100 字符 + 有动作词 → 不识别为知识管道（走原有 NLU）"""
    long_text = "今天搞定了一个非常复杂的项目部署任务，包括前端和后端的代码重构，还有数据库的迁移工作。花了整整一天的时间，终于把所有的问题都解决了。还需要做很多测试工作来确保稳定性，包括单元测试、集成测试和端到端测试。"
    assert len(long_text) > 100
    # 含"搞定了" → 应走完成逻辑，不走 knowledge_text
    a, p = parse(long_text)
    assert a != "knowledge_text"


def test_bt06_unread_command():
    """BT-06: /unread → 识别为 unread 命令"""
    a, p = parse("/unread")
    assert a == "unread"

    a2, p2 = parse("/未读")
    assert a2 == "unread"


# ── Helper function unit tests ──

def test_detect_url():
    assert detect_url("https://example.com") == "https://example.com"
    assert detect_url("看看 https://x.com/post 吧") == "https://x.com/post"
    assert detect_url("没有链接") is None


def test_is_note_clip():
    assert is_note_clip("短文") is False  # too short
    assert is_note_clip("a" * 101) is True  # long enough, no action words
    assert is_note_clip("搞定了" + "a" * 101) is False  # has action word


def test_normalize_knowledge_channel():
    assert normalize_knowledge_channel("telegram") == "telegram"
    assert normalize_knowledge_channel("chrome-clipper") == "chrome_clipper"
    assert normalize_knowledge_channel("mobile-clip") == "mobile_clip"
    assert normalize_knowledge_channel("unknown") == "telegram"


def test_build_knowledge_payload():
    payload = build_knowledge_payload(
        " https://example.com/article ",
        type="url",
        channel="chrome-clipper",
        extracted={"title": " Example ", "content": " Body "},
    )
    assert payload == {
        "type": "url",
        "content": "https://example.com/article",
        "channel": "chrome_clipper",
        "extracted": {
            "title": "Example",
            "content": "Body",
        },
    }


def test_build_goal_payload():
    payload = build_goal_payload(" finish report ", column="this_week", source="telegram")
    assert payload == {
        "text": "finish report",
        "column": "this_week",
        "source": "telegram",
    }

    fallback = build_goal_payload("task", column="someday")
    assert fallback["column"] == "today"


def test_build_schedule_payload():
    payload = build_schedule_payload(
        " client meeting ",
        date_str="2026-04-04",
        time_start="15:00",
        time_end="16:00",
        category="Work",
        notes=" bring deck ",
    )
    assert payload == {
        "title": "client meeting",
        "date": "2026-04-04",
        "timeStart": "15:00",
        "timeEnd": "16:00",
        "category": "work",
        "notes": "bring deck",
    }

    fallback = build_schedule_payload("event", category="Other")
    assert fallback["category"] == "other"


def test_normalize_schedule_category():
    assert normalize_schedule_category("Work") == "work"
    assert normalize_schedule_category("family") == "family"
    assert normalize_schedule_category("unexpected") == "work"


def test_shared_contracts_loaded_from_generated_artifact():
    assert CONTRACTS_PATH.exists()
    assert "telegram" in SHARED_CONTRACTS["knowledge_channel_aliases"]
    assert "today" in SHARED_CONTRACTS["goal_horizons"]
    assert "创建日程" in SHARED_CONTRACTS["understand_action_types"]


def test_resolve_contracts_path_tolerates_single_file_deploy():
    path = resolve_contracts_path("/workspace/main.py")
    assert str(path).endswith("packages/domain/generated/contracts.json")


def test_build_understand_request_payload():
    payload = build_understand_request_payload(
        " 明天下午三点开会 ",
        input_type=" text ",
        context={"chat_id": "telegram:123"},
        dry_run=True,
    )
    assert payload == {
        "input": "明天下午三点开会",
        "input_type": "text",
        "context": {"chat_id": "telegram:123"},
        "dry_run": True,
    }


def test_normalize_understand_response_payload():
    payload = normalize_understand_response_payload({
        "status": "success",
        "action_taken": "创建日程",
        "summary": " 已安排 ",
        "reply_text": " 已安排 ",
        "details": {"type": "schedule", "title": "会议"},
        "page_id": " page-1 ",
    })
    assert payload == {
        "status": "success",
        "action_taken": "创建日程",
        "summary": "已安排",
        "reply_text": "已安排",
        "details": {"type": "schedule", "title": "会议"},
        "page_id": "page-1",
    }


def test_normalize_understand_response_payload_rejects_invalid_action():
    payload = normalize_understand_response_payload({
        "status": "success",
        "action_taken": "创建提醒",
        "summary": "ok",
        "reply_text": "ok",
        "details": {"type": "schedule"},
    })
    assert payload is None


def test_parse_routes_generic_text_to_understand():
    action, payload = parse("明天下午三点和李明开会")
    assert action == "understand"
    assert payload["input"] == "明天下午三点和李明开会"


def test_hm_understand_returns_normalized_response():
    mock_response = Mock()
    mock_response.ok = True
    mock_response.json.return_value = {
        "status": "success",
        "action_taken": "创建日程",
        "summary": " 已安排 ",
        "reply_text": " 已安排 ",
        "details": {"type": "schedule", "title": "会议"},
        "page_id": " page-1 ",
    }
    with patch("main.req.post", return_value=mock_response):
        payload = hm_understand("明天下午三点开会", chat_id="telegram:123")
    assert payload == {
        "status": "success",
        "action_taken": "创建日程",
        "summary": "已安排",
        "reply_text": "已安排",
        "details": {"type": "schedule", "title": "会议"},
        "page_id": "page-1",
    }


def test_handle_uses_understand_reply_when_available():
    with patch("main.hm_understand", return_value={
        "status": "success",
        "action_taken": "创建日程",
        "summary": "已安排",
        "reply_text": "遵命，已安排：2026-04-05 15:00 和&李明开会",
        "details": {"type": "schedule"},
    }):
        reply = handle("明天下午三点和李明开会", chat_id=123)
    assert "已安排" in reply


def test_handle_falls_back_to_local_nlu_when_understand_unavailable():
    with patch("main.hm_understand", return_value=None), patch("main.claude_nlu", return_value=("add", {"t": "写报告", "col": "today"})), patch("main.cmd_add_goal", return_value="✅ 已添加到今日：写报告"):
        reply = handle("写报告", chat_id=123)
    assert reply == "✅ 已添加到今日：写报告"

# CP2b: old in-place Vault writes are retired; messages/cloud goals remain.
def test_retired_vault_entrypoints_never_post():
    import main
    with patch.object(main.req, "post") as post:
        for mode in ("append", "replace", "section", "append-to-section"):
            assert main.obsidian_write("synthetic.md", "Synthetic sample", mode, "## Reflection") is False
        assert main.obsidian_sync_summary("Synthetic summary") is False
        assert main.obsidian_sync_journal("Synthetic journal") is False
        assert main.obsidian_log_decision("Synthetic decision") is False
        post.assert_not_called()


def test_journal_reply_does_not_claim_storage():
    import main
    with patch.object(main.req, "post") as post:
        reply = main.cmd_journal("  Synthetic reflection  ")
        assert "Synthetic reflection" in reply
        assert "Vault 未写入" in reply
        assert "已写入" not in reply
        assert "手动保存" in reply
        post.assert_not_called()
    assert main.cmd_journal("  ").startswith("用法：")


def test_summary_keeps_cloud_review_and_visible_reply_without_vault_write():
    import main
    with patch.object(main, "hm_get_goals", return_value=[]), patch.object(main, "hm_get_schedule", return_value=[]), patch.object(main, "hm_life_command", return_value=True) as review, patch.object(main.req, "post") as post:
        reply = main.cmd_summary()
        assert "每日摘要" in reply
        assert "Vault 未写入" in reply
        review.assert_called_once()
        assert "每日摘要" in review.call_args.kwargs["data"]["generatedSummary"]
        post.assert_not_called()


def test_cloud_goal_success_keeps_truthful_vault_notice():
    import main
    goal = {"id": "synthetic-goal", "text": "Synthetic task", "done": False}
    with patch.object(main, "hm_add_goal", return_value=True), patch.object(main, "hm_get_goals", return_value=[goal]), patch.object(main, "hm_complete_goal", return_value=True), patch.object(main.req, "post") as post:
        assert "已添加" in main.cmd_add_goal("Synthetic task")
        assert "Vault 未写入" in main.cmd_add_goal("Synthetic task")
        reply = main.cmd_complete_goal("Synthetic")
        assert "已完成" in reply and "Vault 未写入" in reply
        post.assert_not_called()


def test_failed_goal_does_not_claim_success_or_vault_write():
    import main
    with patch.object(main, "hm_add_goal", return_value=False), patch.object(main.req, "post") as post:
        assert main.cmd_add_goal("Synthetic task") == "❌ 添加失败"
        post.assert_not_called()


def test_help_does_not_promise_automatic_diary_sync():
    import main
    assert "写入 Obsidian 每日反思" not in main.HELP
    assert "Vault 未写入" in main.HELP


def test_journal_webhook_still_delivers_telegram_reply():
    import main
    request = Mock(method="POST")
    request.get_json.return_value = {"message": {"chat": {"id": 123}, "text": "/journal Synthetic reflection"}}
    with patch.dict(main.CFG, {"CHAT": "123"}), patch.object(main, "tg_send") as send, patch.object(main.req, "post") as post:
        assert main.webhook(request) == ("ok", 200)
        send.assert_called_once()
        assert send.call_args.args[0] == 123
        assert "Synthetic reflection" in send.call_args.args[1]
        assert "Vault 未写入" in send.call_args.args[1]
        post.assert_not_called()


def test_scheduled_summary_still_delivers_with_no_vault_write():
    import main
    with patch.dict(main.CFG, {"CHAT": "123"}), patch.object(main, "hm_get_goals", return_value=[]), patch.object(main, "hm_get_schedule", return_value=[]), patch.object(main, "hm_life_command", return_value=True), patch.object(main, "tg_send") as send, patch.object(main.req, "post") as post:
        assert main.daily_reminder(Mock()) == ("ok", 200)
        send.assert_called_once()
        assert "每日摘要" in send.call_args.args[1]
        assert "Vault 未写入" in send.call_args.args[1]
        post.assert_not_called()
