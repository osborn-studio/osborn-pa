# CP1b Opus 5.5 round 1

Actual model: claude-opus-5-5

# CP1b 旧版 Vault writer 对抗性评审

**范围说明**：本评审只依据提供的 diff 和文件内容静态审阅。我没有执行任何测试，也无法确认线上主机、调用方和请求大小。

## 新引入的问题（按优先级）

### P1-1 兼容性回归：`section`/`mode` 传 `null` 或空串，现在一律返回 400

- **证据**：`write-input.js` 中写的是 `if (section !== undefined) { stringField(section, 1024); ... }`。所以 `section: null` 会被 `stringField` 拒绝。`mode = "append"` 这个默认值只对 `undefined` 生效，`mode: null` 或 `""` 会因为 `!MODES.has(mode)` 返回 400。
- **旧行为**：旧代码在 append/replace 模式下完全不看 `section`，`mode` 为 `null` 或 `""` 时会走 `else` 分支按 append 处理。
- **风险**：Telegram 调用方是 Python（`apps/bot-telegram/main.py`）。像 `def write(path, content, mode, section=None)` 这种辅助函数，序列化后会带上 `"section": null`，这种写法很常见。CP1B-ROLLOUT.md 的调用方清单只写了 "Shape compatible"，没有核对可选字段是否被显式发成 `null`。
- **建议**：
  - 把 `section === null` 当作未提供处理。
  - 在 append/replace 模式下忽略 `section`，至少不要因为它返回 400。
  - `mode: null` 是否改成 400，要等核对完 `main.py` 和 `knowledge-save.js` 的实际 payload 再定。
  - 补一个 `{mode:"replace", section:null}` 的测试。

### P1-2 运行时依赖：`String.prototype.isWellFormed` 需要 Node ≥ 20

- **证据**：`stringField` 调用了 `value.isWellFormed()`。
- **影响**：在 Node 18 上会抛 `TypeError`。这个异常没有 `code`，路由会把它映射成 `invalid_write_request` 400。结果是**所有写入都返回 400**，而且错误被伪装成客户端输入问题，很难排查。
- **建议**：确认 `engines` 字段和本地 writer 主机实际的 Node 版本。或者改成不依赖该 API 的检查，例如用正则匹配孤立代理项。

### P2-1 请求体上限会先于内容上限生效，文档中的"内容 1 MiB"有误导

- **证据**：请求体上限是 2 MiB，按原始字节计算。Python 的 `json.dumps` 默认 `ensure_ascii=True`，`requests` 的 `json=` 参数就走这个默认值。
- **计算**：
  - CJK 字符转义后每字 6 字节（UTF-8 为 3 字节），有效内容上限约等于 1 MiB，基本持平。
  - Emoji 以代理对转义，每个 12 字节（UTF-8 为 4 字节），有效上限只有约 **0.67 MiB**。
  - 大量 `\n` 或控制字符转义后也会膨胀。
- **影响**：两种超限都返回 413，所以不会造成数据损坏。但 ROLLOUT 文档中的上限说明对 Python 调用方不准确。发布门禁第 2 条应改为按**原始请求体字节分布**来核对。

### P2-2 未鉴权的 health 端点变成了配置探测点

- **证据**：`health/route.js` 没有鉴权，却返回 200 或 503。503 覆盖了"私有 token 等于公开 token"这种情况。
- **对比**：旧版总是返回 `{ok:true}`，不泄露任何配置状态。
- **影响**：
  - 匿名请求可以得知 writer 是否已激活。
  - 结合其他路由的探测，还能缩小"公开 token 是否等于私有 token"的判断范围。
  - 测试名 "checks auth before … exposing writer readiness" 与实际情况不符：readiness 其实经由 GET 公开暴露。
- **建议**：给 health 加上与 POST 相同的鉴权，或者在文档中明确接受这一泄露。前提是 `knowledge-save` 的 health 探测本来就带着 token。

### P3-1 根目录检查与实际返回的路径不一致

- **证据**：代码执行 `lstat(root)`，返回的却是 `resolve(root)`。
- **问题一**：如果 `root = "/a/link/.."`，内核会跟随 `link` 再取 `..`，而 `resolve` 是纯词法处理，结果为 `/a`。被检查的目录和最终使用的目录因此不同。
- **问题二**：只拒绝末级符号链接，中间层的符号链接照常放行，所以这项保护并不完整。
- **建议**：先 `resolve` 再 `lstat`。更严格的做法是要求 `realpath(root) === resolve(root)`。
- **运维提示**：该用户的环境普遍用符号链接（例如 `~/Developer`）。如果 `OBSIDIAN_VAULT_PATH` 指向一个符号链接，会直接得到 503。rollout 文档中应写明"必须填写真实路径"。

### P3-2 测试缺口

1. "auth before consuming the body" 用例没有断言 `request.bodyUsed === false`，并不能证明请求体未被消费。
2. 文档声称四种模式的输出字节保持不变，但本文件只测了 append。section、append-to-section 和 replace 缺少与旧实现对照的 golden 用例。read-safety 测试是否覆盖了这几种模式，从 diff 中看不出来。
3. 没有 `section:null`、`mode:""` 的兼容性用例（对应 P1-1）。
4. 测试本身依赖 Node ≥ 20（对应 P1-2），CI 的 Node 版本需要确认。
5. read-safety 测试若对 `node:fs/promises` 做了 mock 且没导出 `lstat`，`configuredWriterRoot` 会吞掉异常并返回 null，测试会得到 503。diff 只加了环境变量 stub，看不出 mock 是否包含 `lstat`，需要确认。

### 仓库卫生

git status 显示仓库根目录有未跟踪的 `node_modules`。提交时不要用 `git add -A`，建议检查 `.gitignore`。

## 已知延后债务（非本 PR 引入，文档已声明或应归入 CP2）

- **并发与原子性**：没有并发编辑保护。`writeFile` 可能先截断文件再写入失败。
- **符号链接 TOCTOU**：检查与写入之间可被替换，包括 `mkdir -p` 可能跟随中途被替换的符号链接。
- **现有文件大小**：现有文件和输出大小都没有上限，append 可以无限增长。现有文件中的非法 UTF-8 会被有损改写。
- **慢速请求体**：没有针对慢速请求体的超时。
- **公开 token 回退**：`knowledge-save` 中私有 token 可回退为公开 token，属于 CP2。
- **旧的正则行为**：`upsertSection` 中的 `\s*$` 在 `m` 模式下会吃掉标题后的空行，属于旧有行为，本次未改变。
- **既有但文档未写明的风险一：路径不限制扩展名或目录**。持有特权 token 的一方可以写入 `.obsidian/plugins/*/main.js`，或写入 `.git/hooks`（如果 vault 用了 obsidian-git），从而在本地造成**代码执行**。建议在下一个切片或 CP2 中改为白名单，例如只允许 `.md`，并排除以点开头的目录。
- **既有但文档未写明的风险二：owner session 路径没有 CSRF 防护**。没有 Origin、`Sec-Fetch-Site` 或 Content-Type 校验，而测试甚至显式接受不带 Content-Type 的请求。它是否可被利用取决于 cookie 的 SameSite 设置。建议列为明确的延后项。

## 结论

**可以作为 DRAFT 保留；不建议合并或激活。**

- 核心的加固方向是正确的：先鉴权、按流计数限制请求体、无 HOME 回退、不自动创建根目录、拒绝 token 冲突、错误信息脱敏。
- 合并前需要：
  1. 核对 `main.py` 和 `knowledge-save.js` 的实际 payload，修复或确认 `null`/空串的兼容性（P1-1）。
  2. 确认运行时为 Node ≥ 20，或移除对 `isWellFormed` 的依赖（P1-2）。
  3. 补上三种模式的 golden 字节测试。
- P2 项可以在合并前通过修改文档或代码处理。
- 延后债务不应阻塞本 PR，但路径白名单和 CSRF 这两项应补进 CP1B-ROLLOUT.md 的 Remaining debt 清单。
