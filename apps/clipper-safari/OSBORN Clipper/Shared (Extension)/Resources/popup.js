// Safari Clipper popup — bundled as plain script (no ES modules)
// iOS Safari Web Extensions do not reliably support ES module imports in popup context.

(function () {
  "use strict";

  // --- Inlined from generated/domain-contracts.js ---
  var KNOWLEDGE_CHANNELS = [
    "telegram", "wechat", "discord", "chrome_clipper",
    "safari_clipper", "mobile_clip", "webhook", "manual"
  ];

  var KNOWLEDGE_CHANNEL_ALIASES = {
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
    "manual": "manual"
  };

  // --- Inlined from knowledge-contract.js ---
  function asNonEmptyString(value, fieldName) {
    if (typeof value !== "string" || value.trim() === "") {
      throw new Error(fieldName + " must be a non-empty string");
    }
    return value.trim();
  }

  function asOptionalString(value) {
    if (value == null || typeof value !== "string") return null;
    var trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  }

  function assertOneOf(value, allowed, fieldName) {
    if (!allowed.includes(value)) {
      throw new Error(fieldName + " must be one of: " + allowed.join(", "));
    }
    return value;
  }

  function normalizeChannel(channel) {
    var normalized = KNOWLEDGE_CHANNEL_ALIASES[channel] || channel;
    return assertOneOf(normalized, KNOWLEDGE_CHANNELS, "channel");
  }

  function createKnowledgeSavePayload(input) {
    var type = assertOneOf(input && input.type, ["url", "text"], "type");
    var content = asNonEmptyString(input && input.content, "content");
    var channel = (input && input.channel) ? normalizeChannel(input.channel) : "telegram";
    var extractedContent = asOptionalString(input && input.extracted && input.extracted.content);
    var extractedTitle = asOptionalString(input && input.extracted && input.extracted.title);

    var payload = { type: type, content: content, channel: channel };
    if (extractedContent || extractedTitle) {
      payload.extracted = {};
      if (extractedTitle) payload.extracted.title = extractedTitle;
      if (extractedContent) payload.extracted.content = extractedContent;
    }
    return payload;
  }

  // --- Popup logic ---
  var DEFAULT_API = "https://humaner.me";
  var browserAPI = (typeof browser !== "undefined" && browser.storage) ? browser : chrome;
  var pageData = null;

  function loadSettings() {
    return new Promise(function (resolve) {
      browserAPI.storage.local.get(["apiUrl", "apiToken"], function (data) {
        data = data || {};
        document.getElementById("api-url").value = data.apiUrl || "";
        document.getElementById("api-token").value = data.apiToken || "";
        resolve({
          apiUrl: data.apiUrl || DEFAULT_API,
          apiToken: data.apiToken || "",
        });
      });
    });
  }

  document.getElementById("save-settings").addEventListener("click", function () {
    var apiUrl = document.getElementById("api-url").value.trim();
    var apiToken = document.getElementById("api-token").value.trim();
    browserAPI.storage.local.set({
      apiUrl: apiUrl || DEFAULT_API,
      apiToken: apiToken,
    });
    setStatus("设置已保存", "success");
  });

  function extractPage() {
    browserAPI.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      var tab = tabs && tabs[0];
      if (!tab) return;

      document.getElementById("page-title").textContent = tab.title || "无标题";
      document.getElementById("page-url").textContent = tab.url || "";

      browserAPI.tabs.sendMessage(tab.id, { action: "extract" }, function (response) {
        if (browserAPI.runtime.lastError || !response) {
          // Content script not injected yet — try programmatic injection
          if (browserAPI.scripting && browserAPI.scripting.executeScript) {
            browserAPI.scripting.executeScript(
              { target: { tabId: tab.id }, files: ["readability.js", "content.js"] },
              function () {
                if (browserAPI.runtime.lastError) {
                  document.getElementById("content-info").textContent = "无法提取此页面";
                  return;
                }
                browserAPI.tabs.sendMessage(tab.id, { action: "extract" }, function (resp) {
                  if (browserAPI.runtime.lastError || !resp) {
                    document.getElementById("content-info").textContent = "无法提取此页面";
                    return;
                  }
                  handleExtractResponse(resp);
                });
              }
            );
          } else {
            document.getElementById("content-info").textContent = "无法提取此页面";
          }
          return;
        }
        handleExtractResponse(response);
      });
    });
  }

  function handleExtractResponse(response) {
    if (response && response.ok) {
      pageData = {
        url: response.url || document.getElementById("page-url").textContent,
        title: response.title,
        content: response.content,
        excerpt: response.excerpt,
      };
      var chars = (response.content && response.content.length) || 0;
      var imgInfo = response.imageCount
        ? " \u00b7 " + response.imageCount + " 张图片" +
          (response.missedImages ? " (补充 " + response.missedImages + " 张)" : "")
        : "";
      var warning = chars < 50 ? " \u26a0\ufe0f 内容较少，Mac mini 将自动补充提取" : "";
      document.getElementById("content-info").textContent =
        "已提取 " + (chars > 1000 ? Math.round(chars / 1000) + "K" : chars) + " 字符" + imgInfo + warning;
      document.getElementById("page-title").textContent = pageData.title;
      document.getElementById("save-btn").disabled = false;
    } else {
      document.getElementById("content-info").textContent =
        "提取失败: " + ((response && response.error) || "未知错误");
    }
  }

  document.getElementById("save-btn").addEventListener("click", function () {
    if (!pageData) return;

    var btn = document.getElementById("save-btn");
    btn.disabled = true;
    btn.textContent = "保存中...";
    setStatus("正在发送到知识库...", "saving");

    loadSettings().then(function (settings) {
      if (!settings.apiToken) {
        setStatus("请先在设置中填入 INBOX_TOKEN", "error");
        btn.disabled = false;
        btn.textContent = "剪藏到知识库";
        return;
      }

      var payload;
      try {
        payload = createKnowledgeSavePayload({
          type: "url",
          content: pageData.url,
          channel: "safari_clipper",
          extracted: {
            title: pageData.title,
            content: pageData.content,
          },
        });
      } catch (e) {
        setStatus("❌ " + e.message, "error");
        btn.disabled = false;
        btn.textContent = "重试";
        return;
      }

      fetch(settings.apiUrl + "/api/knowledge-save", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + settings.apiToken,
        },
        body: JSON.stringify(payload),
      })
        .then(function (res) { return res.json(); })
        .then(function (data) {
          if (data.ok) {
            if (data.status === "duplicate") {
              setStatus("📎 已保存过: " + data.title, "success");
            } else {
              setStatus("✅ 已保存到 " + data.folder + " | " + data.title, "success");
            }
            btn.textContent = "✓ 已剪藏";
          } else {
            setStatus("❌ " + (data.error || "保存失败"), "error");
            btn.disabled = false;
            btn.textContent = "重试";
          }
        })
        .catch(function (err) {
          setStatus("❌ 网络错误: " + err.message, "error");
          btn.disabled = false;
          btn.textContent = "重试";
        });
    });
  });

  function setStatus(text, type) {
    var el = document.getElementById("status");
    el.textContent = text;
    el.className = "status " + (type || "");
  }

  loadSettings();
  extractPage();
})();
