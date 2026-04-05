"""Knowledge Pipeline bot-side tests (BT-01 to BT-06)"""
import os, sys
# Stub env vars before importing main
os.environ.setdefault("TELEGRAM_TOKEN", "test")
os.environ.setdefault("OPENAI_API_KEY", "test")
os.environ.setdefault("AUTHORIZED_CHAT_ID", "123")
os.environ.setdefault("HUMANER_URL", "https://humaner.me")
os.environ.setdefault("HUMANER_INBOX_TOKEN", "test")

from main import parse, detect_url, is_note_clip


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
