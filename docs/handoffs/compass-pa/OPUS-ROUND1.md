# Opus 5.5 CP1a review

Tool-less review of supplied source and test results; no independent execution.

# CP1a 独立审查：obsidian-write 读失败安全修复

## 结论
**代码修复正确，建议有条件合并。** 路由代码本身没有阻断缺陷。测试里有一处必须修：日志不泄露的断言对旧代码无效。修完即可合并。

说明：本次按要求只读、未调用工具。测试结果（修复前 14 fail / 6 pass，修复后定向 38 pass）采用你提供的数据，我没有复跑。

## 修复本身（正确）
- **读失败即停写：** 只有 `ENOENT` 被吞掉，其他读错误一律抛出，走到外层 catch 返回 500，不会进入 `writeFile`。
  - 没有 `code` 的普通 Error、`null`、非对象异常都会被抛出，这是正确的保守行为。
- **四种模式都覆盖：** `append`、`replace`、`section`、`append-to-section` 都在 `readFile` 之后，全部受保护。
- **不泄露原始错误：** 外层 catch 不再输出 `err.message`，也不再记录 err 对象。`mkdir` 和 `resolveVaultWritePath` 的异常也一并脱敏。
- **原有行为保留：** 鉴权顺序（401 在任何 IO 之前）、路径解析、四种模式的成功输出都没变。

**有意的行为变化（符合范围，建议写进 PR 说明）：**
- `replace` 模式遇到"可写但不可读"的文件，以前能覆盖，现在返回 500。
- 请求缺少 `section` 字段、同时读取失败时，以前返回 400，现在返回 500，因为读取发生在 section 校验之前。

## 测试问题

### 必须修
**日志脱敏断言对旧代码是空检验。**
- 旧代码的写法是 `console.error("[obsidian-write]", err)`。
- `JSON.stringify` 处理 Error 对象时不会序列化 `message`，只会输出可枚举属性，例如 `{"code":"EACCES"}`。
- 所以 `not.toContain(root)` 和 `not.toContain("sensitive text")` 对旧代码同样能通过，无法防止日志泄露回归。
- **改法：** 精确断言 `expect(log.mock.calls).toEqual([["[obsidian-write] vault_write_failed"]])`。或者用 `util.format(...call)` 序列化后再做 `not.toContain` 检查。

### 建议修（非阻断）
1. **给写入 spy 加正向对照。** `vi.resetModules()` 之后，路由拿到的 `writeFile` 是否就是 `wrapped.writeFile`，目前没有证据。建议在成功路径的用例里加 `expect(wrapped.writeFile).toHaveBeenCalledTimes(1)`，证明 spy 确实生效，否则 `not.toHaveBeenCalled()` 可能是空检验。
   - 目前真实文件内容的断言已经兜底了数据保全，所以这条不阻断。
2. **缺少路径解析阶段的脱敏用例。** 可以让 `lstat` 或 `mkdir` 抛出非 ENOENT 错误，验证响应和日志同样被脱敏。
3. **`chmod 000` 用例没断言响应体。** 建议补上 `toEqual({ error: "vault_write_failed" })`。
4. **`append-to-section` 的期望值把空行丢失固化了。** 期望值里 `New text\n## Later` 之间没有空行。这是既有的格式行为，测试等于锁定了它，建议加注释说明。

### 小项
- 文件头注释改成了 "INTEGRATION_TOKEN or owner session"。请对照 `integration-auth.js` 里 `privilegedAuth` 的实际逻辑确认准确。
- 日志现在完全没有诊断信息。可以只记录白名单化的 `err.code`（匹配 `/^E[A-Z]+$/` 才记录），便于排障且不泄露内容。

## 既有问题（不属于本次，建议放 CP1b）
1. **写入不是原子的。** `writeFile` 先截断再写，进程崩溃或磁盘写满时会丢失或截断整篇笔记。应改为同目录临时文件加 `fsync` 再 `rename`。这是本修复之外最大的数据安全缺口。
2. **非 UTF-8 文件会被静默损坏。** 已有文件如果含非法 UTF-8，`readFile(..., "utf-8")` 会把坏字节替换成 U+FFFD 再写回，造成不可逆损坏。本质上和本次修的"读失败"是同一类问题，只是以"读成功但有损"的形式出现。
3. **TOCTOU 符号链接风险。** `resolveVaultWritePath` 检查之后、`readFile`/`writeFile` 之前，路径可能被换成符号链接，而 `writeFile` 会跟随符号链接（这属于并发范畴，本次不声明）。
4. **校验顺序问题。** `mkdir` 在校验 `mode`/`section` 之前执行，请求返回 400 时仍可能已经建好了目录。
5. **输入校验宽松（本次不声明严格校验）：**
   - 未知 `mode` 会静默按 append 处理。
   - `section` 为非字符串时，`.match` 抛出 TypeError，被错误地归类为 `vault_write_failed` 并返回 500。
   - 请求体和 `content` 没有大小上限。
6. **错误码过于笼统。** 统一的 `vault_write_failed` 让 TideBot 无法区分可重试（如 ENOSPC、EIO）和不可重试（如 EACCES）的错误。后续可以增加稳定的错误分类码，只追加、不改变现有语义。
7. **响应里的 `path` 原样回显调用方输入**，而不是规范化后的相对路径。
