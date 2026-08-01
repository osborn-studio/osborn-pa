# QA Test Plan — OSBORN Voice Command System

## Test Environment
- Production: osbornpa.com
- Devices: Desktop Chrome, iPhone Safari, Android Chrome
- Prerequisites: Logged in with a Supabase session (the legacy
  `humaner_session` cookie is retired). `/api/voice-command` requires a
  privileged caller: the browser FAB works through the session cookie;
  external clients such as the iOS Shortcut must send
  `Authorization: Bearer <INTEGRATION_TOKEN>` and must be updated whenever
  that private credential rotates.

---

## TC-01: FAB 可见性
| # | Step | Expected | Priority |
|---|------|----------|----------|
| 1 | 打开 osbornpa.com 首页 | 右下角看到麦克风 FAB 按钮，有青色辉光 | P0 |
| 2 | 打开 /knowledge | FAB 同样可见 | P0 |
| 3 | 打开 /portal | FAB 同样可见 | P0 |
| 4 | 打开 /login（未登录） | FAB 应该可见但点击后需要先登录 | P1 |
| 5 | 手机端 | FAB 在底部导航上方，不遮挡 | P0 |

## TC-02: 语音识别（基本流程）
| # | Step | Expected | Priority |
|---|------|----------|----------|
| 1 | 点击 FAB | 面板滑出，FAB 变红色脉冲，显示"正在听..." | P0 |
| 2 | 说"加一个目标，完成季度报告" | 显示转写文字 → "处理中..." → 显示结果 | P0 |
| 3 | 等待 4 秒 | 面板自动状态重置为 IDLE | P1 |
| 4 | 再次点击 FAB（在 LISTENING 状态） | 停止录音 | P1 |

## TC-03: 目标管理
| # | Voice Command | Expected Action | Expected Response | Priority |
|---|--------------|-----------------|-------------------|----------|
| 1 | "加一个目标，完成季度报告" | goal_add → POST /api/notion-goals | "已添加目标：完成季度报告" | P0 |
| 2 | "添加一个明天的目标，买菜" | goal_add {column:tomorrow} | 目标出现在 tomorrow 列 | P1 |
| 3 | "完成第一个目标" | goal_done {goalIndex:1} | 对应目标被标记完成 | P0 |
| 4 | "完成第三个目标" | goal_done {goalIndex:3} | 如果不存在第三个，显示"找不到对应的目标" | P1 |

## TC-04: 日记
| # | Voice Command | Expected Action | Expected Response | Priority |
|---|--------------|-----------------|-------------------|----------|
| 1 | "记日记，今天很充实" | diary_add | "日记已记录" | P0 |
| 2 | "记一下，下午跟客户开了会" | diary_add | 日记写入 Supabase | P0 |

## TC-05: 日程
| # | Voice Command | Expected Action | Expected Response | Priority |
|---|--------------|-----------------|-------------------|----------|
| 1 | "今天有什么日程" | schedule_query | 返回今日日程列表 | P0 |
| 2 | "明天下午三点开会" | schedule_add | 日程添加到 Notion | P1 |

## TC-06: 导航
| # | Voice Command | Expected Action | Expected Response | Priority |
|---|--------------|-----------------|-------------------|----------|
| 1 | "打开知识库" | navigate {page:/knowledge} | 1 秒后跳转到 /knowledge | P1 |
| 2 | "去 Portal" | navigate {page:/portal} | 跳转到 /portal | P1 |

## TC-07: Mac mini 秘密武器
| # | Voice Command | Expected Action | Expected Response | Priority |
|---|--------------|-----------------|-------------------|----------|
| 1 | "动用秘密武器，帮我分析一下这篇文章" | mac_command | "收到，已交给 Mac mini 后台处理" | P2 |
| 2 | "交给后台处理" | mac_command | 写入 Supabase 队列 | P2 |

## TC-08: 错误处理
| # | Scenario | Expected | Priority |
|---|----------|----------|----------|
| 1 | 点击 FAB 但不说话（8 秒超时） | 显示文字输入框 fallback | P0 |
| 2 | 拒绝麦克风权限 | "请允许麦克风权限后再试" | P0 |
| 3 | 说一段无法理解的话 | "抱歉，我不太确定您的意思" + 帮助提示 | P0 |
| 4 | 网络断开时点击 FAB | 语音识别可能仍然工作（本地处理），但 API 调用会失败 → "暂时无法响应" | P1 |
| 5 | 3 秒内连续点击 FAB | debounce 防止重复 | P1 |

## TC-09: 文字 Fallback
| # | Step | Expected | Priority |
|---|------|----------|----------|
| 1 | 语音超时后出现文字输入框 | 输入"加目标，测试" → 点击发送 | P0 |
| 2 | 文字指令执行 | 同语音指令一样的效果 | P0 |

## TC-10: TTS 语音反馈
| # | Step | Expected | Priority |
|---|------|----------|----------|
| 1 | 成功执行指令后 | 浏览器朗读 JARVIS 风格的回复 | P2 |
| 2 | 手机静音模式 | 不应该强制播放声音 | P2 |

## TC-11: 对话历史
| # | Step | Expected | Priority |
|---|------|----------|----------|
| 1 | 执行 3 次指令 | 面板底部显示 3 条历史记录 | P1 |
| 2 | 历史记录格式 | 时间 + 转写文字 + 回复 | P1 |
| 3 | 最多 10 条 | 超过 10 条后最早的被移除 | P2 |

## TC-12: 响应式
| # | Device | Expected | Priority |
|---|--------|----------|----------|
| 1 | Desktop (>600px) | FAB 在右下角，面板在 FAB 上方 | P0 |
| 2 | iPhone Safari | FAB 在底部导航上方，面板不遮挡导航 | P0 |
| 3 | Android Chrome | 同 iPhone | P0 |
| 4 | iPad | 同 Desktop | P1 |

## TC-13: JARVIS 视觉效果
| # | Element | Expected | Priority |
|---|---------|----------|----------|
| 1 | FAB idle | 毛玻璃背景 + 青色辉光边框 | P1 |
| 2 | FAB listening | 青色实心 + 脉冲动画 | P1 |
| 3 | FAB result | 绿色背景闪烁 | P2 |
| 4 | Panel | 毛玻璃 + 辉光边框 + slide-up 动画 | P1 |

---

## Summary
| Priority | Count | Description |
|----------|-------|-------------|
| P0 | 14 | Must pass — blocking for release |
| P1 | 12 | Should pass — important UX |
| P2 | 6 | Nice to have — polish |
| **Total** | **32** | |
