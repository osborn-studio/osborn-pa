# CP2a Opus 5.5 audit

Actual model: claude-opus-5-5

# CP2a 审计结论：有条件通过，需修改后合并

以下结论只基于你提供的 diff 和完整文件。我没有运行测试，也没有读取仓库里的其他文件。

## P1：合并前应处理

**1. 私有 token 只在客户端这一侧生效，写入端未验证**
- 本补丁只保证调用方不再发送 `INBOX_TOKEN`。
- `/api/obsidian-write` 服务端认哪个 token，diff 里看不到。默认 `OBSIDIAN_WRITE_URL` 是 `localhost:3000`，说明写入端很可能就在同一个 app 里。
- 如果服务端仍按 `INTEGRATION_TOKEN || INBOX_TOKEN` 鉴权，持有公开 token 的人仍能直接写 Vault，本补丁的安全收益接近于零。
- **建议**：在交接文档里明确"服务端鉴权不在范围内"，或者补一个服务端拒绝公开 token 的测试。

**2. 失败被静默吞掉，生产环境可能整体退化成全部 queued 而无人察觉**
- `requestWriter` 的 catch 不打任何日志，把 redirect、超时、DNS、连接拒绝、非 2xx 都统一返回 `false`。
- 常见触发场景：生产的 `OBSIDIAN_WRITE_URL` 依赖 http→https、裸域→www，或 Next `trailingSlash` 产生的 308。补丁前 POST 会跟随 307/308 并成功；补丁后每次都 redirect error，全部进队列，响应里也没有 `direct_write_blocked_reason`。
- **建议**：只记录粗粒度类别（`redirect`/`timeout`/`network`/`http_<status>`），不带 URL、token 或正文。或者新增附加字段 `direct_write_outcome`。

**3. ACK 丢失时状态不可区分**
- 连接被拒绝时一定没写入；10s 超时或发送后断连时，状态是未知的。两种情况现在都变成 `queued`。
- 超时的 abort 只取消客户端，服务端可能已经 replace 成功。之后旧 consumer 会用 `mode:"replace"` 重放，覆盖用户在这期间对笔记的手工编辑。
- 这个风险文档里写了，但响应里没有暴露。
- **建议**：附加 `direct_write_outcome: "uncertain"` 与 `"rejected"`，不改变 `status`，符合 AGENTS 的 additive 原则。

**4. 延迟预算没有核对**
- 最坏情况下 health 3s + write 10s = 13s，还要叠加 extract/classify 的 LLM 耗时。
- 如果路由的 `maxDuration` 更短，函数会在 canonical 已保存、enqueue 之前被杀掉。客户端重试时，text 类型没有去重，会产生重复记录。
- 旧代码 write 没有超时，所以这不是新引入的回归。但既然声称"bounded"，就应该对照路由的实际时限核实。

## P2：兼容性与安全细节

- **HTTP 明文发送 bearer**：没有校验 `OBSIDIAN_WRITE_URL` 的协议。建议非 loopback 地址必须用 https。
- **`OBSIDIAN_WRITE_URL` 未设置时回落 localhost**：私有 token 会发给本机 3000 端口上的任何进程。可以考虑增加 `private_writer_url_not_configured`（本地开发可以显式配置）。
- **`private_writer_token_conflict` 泄露配置状态**：它会返回给所有持公开 token 的客户端，等于告诉对方"你的 token 就是 writer token"。风险低，但建议响应里合并成一个泛化 reason，细节只写日志。
- **尾部换行会被判为 invalid**：secret 文件末尾常带换行，会被判为 `private_writer_invalid_config`。行为本身合理，但上线清单应写明这一点。

## 测试质量

1. **超时测试证明不了是 10s**：只推进了 10001ms，即使错用 3s 也能通过。应先断言 9999ms 时仍未完成。
2. **health 挂起没有测试**：缺 3s abort 的测试，也缺"health 非 2xx 不发 POST"的测试。
3. **URL 分支没覆盖 `directWriteBlockedReason` 透传**：`capture()` 只走 text 分支，而文档声称两个分支都覆盖了。
4. **transport 失败后缺断言**：应断言 `direct_write_blocked_reason` 为 undefined，防止以后误报配置问题。
5. **mock 没带 `body`**：`response.body.cancel()` 的路径只在 loopback 测试里间接覆盖。
6. **现有路由测试掩盖了回归**：它们统一 stub 了 `INTEGRATION_TOKEN`，路由层没有任何用例覆盖"生产只配 INBOX_TOKEN → 全部 queued"。建议在路由层补一条。

## Nit

- `knowledge-save.js` URL 分支里 `directWriteBlockedReason,` 缩进少了 2 格。

## 语义确认（无问题）

- saved/queued/duplicate 的判定路径没有变化。
- duplicate 分支不带 reason。
- 字段只在有值时附加，旧客户端不受影响。
- transport 异常不再在 canonical 保存后抛出，改走 enqueue。这对旧行为是修复，不是回归。
