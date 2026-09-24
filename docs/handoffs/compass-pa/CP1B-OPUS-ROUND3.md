# CP1b Opus 5.5 final targeted verification

Actual model: claude-opus-5-5

**结论：本次改动无阻断项（APPROVE，仍为 Draft，部署继续受 host/caller/size 盘点约束）。**

**逻辑核对**
- `configuredWriterRoot` 要求 `INTEGRATION_TOKEN` 或 `OWNER_USER_ID` 至少有一个非空，否则返回 null。这和 `privilegedAuth` 的两条通过路径一致：私有 bearer，或 owner session（缺 `OWNER_USER_ID` 时 fail closed）。“无凭据时 health 返回 200”的缺口已经关闭。
- 公私 token 碰撞检查只在私有 token 存在时生效。session-only 部署下 `privilegedAuth` 本来就拒绝 inbox token，所以不需要这项检查，不构成绕过。
- health 只报告布尔可用性，不做逐个调用方的鉴权，文档表述与实现一致。
- 两条新测试覆盖了：无凭据时 public bearer 返回 401、health 返回 503；session-only 时 owner 返回 200、非 owner 返回 401。与实现相符。

**非阻断项（建议后续清理）**
1. **trim 不对称**：readiness 用 `.trim()` 判断，`privilegedAuth` 用原值比较。
   - 例如 `OWNER_USER_ID="x "` 时，readiness 报 200，但 session 永远匹配不上。
   - 反方向（全空白值）是 readiness 报 503，属于 fail closed。
   - 所以最坏结果只是 health 误报可用，不会放宽鉴权。建议抽一个共享的 `normalizedAuthConfig()`，供两处共用。
2. **测试空白**：
   - `OWNER_USER_ID` 为纯空白、且无私有 token 时应返回 503，这条没有测试。
   - session mock 忽略传入参数，所以没有验证 `inboxToken: null` 的隔离。后者属于既有代码，不是本次引入的。
3. **未见 `obsidian-write/route.js` 本体**：“先鉴权、后检查配置”的顺序只能从测试推断（401 且 `bodyUsed=false`；碰撞 + session 返回 503），我没有直接核对实现。

我没有执行测试。“84 项通过”和“红测复现”都依据 Codex 的报告。
