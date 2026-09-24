# CP1b Opus 5.5 round 2

Actual model: claude-opus-5-5

# CP1b 第二轮复核结论

**范围**：只依据本次提供的代码、测试、文档和调用方片段做静态审阅。我没有运行测试，229/5041 全量通过和 82 条聚焦用例通过都是你转述的结果，我没有复现。`privilegedAuth` 和 `vault-path.js` 的源码不在材料里，下文涉及它们的判断都标为"待确认"。

## 一、上轮问题的处理情况

| 项 | 结论 | 依据 |
|---|---|---|
| P1-1 `null` 或空串的 `mode`/`section` | **关闭** | Python 的 `if section:` 在没有 `section` 时直接省略该字段；`knowledge-save.js` 固定发送 `mode:"replace"`，也不带 `section`。严格枚举是计划中接受的行为，文档已写明。read-safety 的 golden 测试在 append/replace 请求里带了合法的 `section`，证明合法 `section` 不影响这两种模式。 |
| P1-2 `isWellFormed` 的运行时依赖 | **关闭** | 根目录 `engines` 为 `>=22`，发布门禁第 1 条写明使用 Node 22/24。 |
| P2-1 原始请求体上限与内容上限 | **关闭** | 文档已写明两个上限各自独立生效，并提到了 `ensure_ascii` 和 emoji 代理对。新增的 emoji 用例计算正确：175000×12 字节超过 2 MiB，解码后 700000 字节小于 1 MiB。恰好 2 MiB 和多 1 字节的边界用例也正确。 |
| P2-2 health 公开可用性布尔值 | **接受** | 文档明确接受这一披露。POST 的鉴权顺序由 `OBSIDIAN_WRITER_HOST=""` 时仍返回 401 的用例证明。 |
| P3-1 根目录先 `lstat` 后 `resolve` | **关闭** | 现在先 `resolve` 再 `lstat`，检查和写入使用同一路径。`/missing/..` 用例能区分新旧实现。中间层符号链接不做认证，文档已写明。 |
| P3-2 测试缺口 | **关闭** | 已补 `bodyUsed === false` 断言。四种模式的 golden 字节测试已在 read-safety 中给出。fs mock 用 `...actual` 展开，`lstat` 仍是真实实现。 |

## 二、新发现，均在本 PR 范围内

### P2-A（待确认，可能升为 P1）：`INTEGRATION_TOKEN` 为空时，token 冲突守卫不生效

- **现象**：`configuredWriterRoot` 只在 `privateToken` 为真值时比较公开 token。私有 token 未配置时，health 返回 200，写入端视为可用。
- **需要确认**：未配置私有 token 时，`privilegedAuth` 是否会回退接受 `INBOX_TOKEN`。调用方 `knowledge-save.js` 本身就有这种回退写法，所以这个可能性不低。
  - 如果会回退，冲突守卫就被完全绕过，属于 **P1**。
  - 如果不会回退，health 仍然会报 200，但所有 bearer 写入都返回 401，就绪信号失真。
- **建议**（改动很小，两个都做）：
  1. `privateToken` 为空时，`configuredWriterRoot` 直接返回 `null`，实现 fail-closed。这个 legacy writer 的机器调用方都走 bearer，这样改没有合理的回归风险。
  2. 补一条用例：`INTEGRATION_TOKEN=""` 加公开 bearer，断言 POST 返回 503 或 401，GET 返回 503。

### P2-B（待核对，非阻塞）：生产方截断字符串可能产生孤立代理项

- **现象**：如果 `knowledge-save` 生成标题、文件名或摘要时用了 `.slice()`/`.substring()`，可能在 emoji 中间截断。`JSON.stringify` 会把孤立代理项转义为 `\udXXX`，现在会得到 400。旧实现会把它写成 U+FFFD。
- **影响**：canonical 记录仍然保留，不会丢数据，但这一路物化会失败。
- **文档问题**：调用方清单中写的"Payload shape compatible"没有覆盖这种情况。
- **建议**：发布门禁第 2 条补一项"核对生产方截断逻辑"，或者在生产方调用 `toWellFormed()`。服务端的拒绝策略不需要改。

### 其他

我没有发现其他新的阻塞项。我复核了以下几处，没有看到问题：

- 流读取的取消和 `releaseLock` 顺序
- `fatal` 解码
- section 正则中 `.` 不匹配行终止符，加上控制字符和 U+2028/U+2029 的双重排除
- 根目录判定 `resolve(root) === parse(root).root`
- 各用例的字节算术

## 三、明确延后、不阻塞本 PR 的项（文档已登记）

- 原子写入、并发编辑、符号链接 TOCTOU、现有文件大小和输出大小无上限、非法 UTF-8 被有损改写
- 慢速请求体超时
- `knowledge-save` 的公开 token 回退（CP2）
- `upsertSection` 中 `\s*$` 的旧行为
- 路径不限扩展名或目录，可写入 `.obsidian/plugins` 或 `.git/hooks`
- owner-session 的 CSRF 防护
- 未知调用方的盘点

## 四、结论

**有限批准（APPROVE WITH LIMITATIONS）**，仅作为不激活的代码合入。合入前需要：

1. 确认或修复 P2-A。建议直接加上"私有 token 为空时返回 `null`"并补测试。
2. 在文档中补上 P2-B 这一核对项。

**生产激活仍然阻塞**，门禁条件仍按 CP1B-ROLLOUT.md 第 1–6 条执行，PR 保持 draft。
