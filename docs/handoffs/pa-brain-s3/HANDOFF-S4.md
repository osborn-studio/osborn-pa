# 第四站开工交接：S3 门槛已解除

S3.4 已在用户明确授权后完成。入口：[真实样例、回执、截图、候选包](walkthrough/README.md)。未更新生产服务。第四站产品功能尚未实现，不能把独立包校验算作 Alpha 数据库导入成功。

## 工作区和版本

- Alpha 远端：`https://github.com/osborn-studio/osbornalpha`，默认分支 `main`。
- 2026-09-22 重新拉取到此前为空的 `/Volumes/AIMATE_WORK/Developer/CodeX/OsbornAlpha`。
- 当前源码 SHA：`64d01e58f9066165ca43e6d17f241b4be2cc290a`；工作区干净，没有修改 Alpha 代码。
- PA 实现：`db842d3`；Brain：`3f7f48582fac52efb16de9aa1a451d1b0a7426e5`。
- 第四站原始工作包：[04-Alpha-投研与观察登记.md](/Volumes/AIMATE_WORK/Developer/CodeX/GithubRadar/reports/jev-2026-09-21/implementation-v1.2-2026-09-22/04-Alpha-投研与观察登记.md)。以其 S4a/S4b、共享契约和 v1.2.1 部署边界为准。

## 输入

真实本次下载：`walkthrough/research-candidate-pack.json`；解包目录：`walkthrough/candidate-pack/`；独立信任配置：`walkthrough/alpha-trusted-config.json`；授权来源：`walkthrough/AUTHORIZATION.json` 和 `walkthrough/evidence/authorization.json`。

候选格式 `research-candidate-pack/1.0`；schema digest `4a16eed9ac9fc20aba0c5a6379c1744de6b3fe9c344fba1743039b30167053c0`。来源仍使用冻结 S1 schema digest `0332392777529977ded8d4bb7aa7726b1709cd3215f7c5a59933349b89109a35`。本次 payload digest 以 `walkthrough/evidence/walkthrough.json` 为准，不能重写 manifests/golden 使其过验。

用户授权仅限这份新编写的合成工程样例：本机 PA 展示、Brain 加工、Alpha 本地验收；私人材料和外部模型处理继续 deny。配置含本次生成的独立 scope，Alpha 必须显式映射到隔离的合成主体；不得套用实际用户或服务角色绕过 scope。授权有截止时间，过期应 blocked，不修改旧 grant 掩盖过期。已有测试 golden 仍标 fixture，不可导入为真实成果。

已从 Alpha 目录执行以下独立校验（无 PA/Brain 服务运行）：

```sh
node /Volumes/AIMATE_WORK/Developer/CodeX/Osborn-PA/apps/web/scripts/bridge/reader-cli.mjs verify-candidate \
  /Volumes/AIMATE_WORK/Developer/CodeX/Osborn-PA/docs/handoffs/pa-brain-s3/walkthrough/candidate-pack \
  /Volumes/AIMATE_WORK/Developer/CodeX/Osborn-PA/docs/handoffs/pa-brain-s3/walkthrough/alpha-trusted-config.json
```

## 已核实的 Alpha 起点

`src/lib/research/sources.ts` 现有 `ingestSource` 按 `(user_id, content_hash)` 幂等，存在 Source/Entity/Thesis 与研究服务。新 importer 要保留上游 owner/source/version/hash 和传播 occurrence，不能只因相同正文丢掉来源。复用证券主数据/别名、权限和预算机制。

仓库 package.json 要求 Node `>=22.13.0 <23`；已有 `test`、`typecheck`、`lint`、`build`、`e2e`。不要直接假设本机 Node 26 适用，也不要在未跑过时声称 Alpha 测试通过。

## 第四站出口

按原始工作包先完成 S4a：候选/SourceVersion → 人工决定 → 冻结 pending 观察，冻结 market-policy/1.0 文本/hash/样例及 evaluator-auth 设计，确定性事务/CAS/outbox、数据库外追加回执；然后完成 S4b 变化卡和复核。保留暴露信息；本次由代理操作的样例不能冒称独立 human_before 投研样本。无价格结果如实 pending，不开启交易、生产迁移、Jev 或外部模型处理。

第四站验收后输出 `alpha-observation-contract/1.0`、golden、K 线 DTO schema/hash/脱敏样例以及 S5 纯计算需求。D1 云端部署门槛不属于本次 S3.4 自动授权，不迁移 Alpha/DSH。
