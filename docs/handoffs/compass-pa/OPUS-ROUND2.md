# Opus 5.5 CP1a final review

Tool-less source/evidence review, not independent test execution.

**结论：无阻断缺陷，可有限合入（APPROVE WITH LIMITATIONS）**

**一、生产代码（CP1a 范围内正确）**
- 非 ENOENT 读错误会重新抛出，进入外层 catch，四种 mode 都不会走到 `writeFile`。replace 模式也一并停止，符合“stop all writes”。
- 外层 catch 现在统一覆盖 resolve、mkdir、read、write 四类失败。响应和日志都只含固定字符串，不再泄露 `err.message`、路径或正文。
- 鉴权、400 分支、mode 语义和路径解析都未改动。头注释改为 privilegedAuth 的实际语义，是准确的文档修正。

**二、测试（无阻断，有小缺口）**
- 已有正向 `toHaveBeenCalledTimes(1)` 对照，证明测试里的 `wrapped.writeFile` 与 route 使用的是同一个 mock 实例，`not.toHaveBeenCalled` 不是空断言。
- section 和 append-to-section 的期望字节我手工推演过，与现有实现一致，锁定了原行为。
- 非阻断缺口：
  1. 真实 chmod 000 用例没有断言 `log.mock.calls`。
  2. 缺少“无 code 的普通 Error”用例，可补。
  3. `blocked/note.md` 用例未证明失败发生在哪一步（resolve 还是 mkdir），标题中“before reading”属推断，建议改成“before writing”。

**三、范围表述需收紧**
- ENOSPC 用例是在调用真实 `writeFile` 之前 mock 抛错，只证明了脱敏，**不能**证明真实写失败时原文件得以保留。
- 应表述为“读失败时不写内容”，而不是“不产生任何 FS 变更”：`mkdir(VAULT_ROOT)` 和 `mkdir(dirname)` 仍在读之前执行。
- 日志完全不含 `error.code`，排障能力下降。可选改进：仅记录白名单内的 code（如 EACCES/EIO），不算阻断。

**四、既有问题（留给 CP1b，非本补丁引入）**
1. `writeFile` 非原子：先截断再写。真实 ENOSPC/EIO 可能留下截断的笔记，需要改为 temp+fsync+rename。
2. TOCTOU：ENOENT 与写入之间若文件被其他写者创建，会被覆盖。另有并发读改写导致的丢失更新，无锁。
3. 悬空符号链接：`readFile` 返回 ENOENT 后，`writeFile` 会跟随链接创建目标文件。需要确认 `resolveVaultWritePath` 是否 realpath 父目录并拒绝 symlink 叶子。
4. 以 utf-8 读取非 UTF-8 文件会静默替换成 U+FFFD，append/section 写回后造成损坏。
5. `section` 字段和 `content` 的大小、类型未做严格校验。`section` 的级别匹配依赖输入格式。

以上均不影响本次 CP1a 合入，也不应在交付说明中声称已解决。
