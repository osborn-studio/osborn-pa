# PA candidate revocation producer / PA 候选撤权发布端

Status: local acceptance only. `apps/web/scripts/revocation/candidate-producer.sql` is deliberately outside automatic migrations. No HTTP endpoint, signature key, production role or feature flag is installed.

候选实现以 PA grant 变更为权威，记录版本快照并撤销旧版本；来源撤回和范围撤权生成独立、事务性的连续序号。普通阅读 outbox 不作为撤权序号来源。首次观察仅代表切换时点的快照，不能证明此前的历史授权；旧 Alpha binding 仍需明确重新绑定。

Run `bash apps/web/scripts/revocation/test-producer.sh` from this worktree. It creates a temporary socket-only PostgreSQL cluster, applies the existing canonical/bridge/reader migrations, then the candidate schema. Tests use newly authored synthetic metadata. The harness stops the cluster and retains local evidence files; it rejects ambient PostgreSQL connection configuration.

本地验收覆盖首次快照、重复请求、阅读事件不污染撤权序号、旧版本保留、重复撤权、事务回滚、来源撤回、分页、心跳和跨用户查询。SQL fixture 用于事务行为测试，不宣称完整 source-pack 或已签名网络传输验收。

Pending: explicit cutover protocol, least-privilege writer/feed reader roles, signed transport, bounded response bytes, export version metadata, consumer registration and production recovery/release gates. The current candidate functions are tested as local administrator; they are not an authorization boundary for public callers. Existing Cloud canonical ingest remains unchanged.


Audit follow-up: first Opus5.5 review found four groups of gaps. Candidate now observes previously unsnapshotted grants at withdrawal, revokes deleted grants/sources, rejects TRUNCATE, and freezes source scope/identity changes while grant evidence exists. Explicit rebind/cutover is required instead of silently moving authorization. The harness executes the reviewed Supabase reader migration directly. Additional independent fixtures cover trigger no-op, scope-only revocation, workspace separation and combined field changes. Python/psql tests observe advisory contention, committed-head visibility and an actual transaction rollback across sessions. Second audit found reversible control fields, mutable log state and Python optimization-sensitive assertions. Fixed with irreversible control guards, append-only log guards, deferred head/event/snapshot consistency checks, explicit Python checks and isolated Python invocation. Final fixes are host-verified, not independently re-reviewed.

Cross-repository verification additionally passes a fresh PA page through Alpha's signed validator and candidate transaction in a second disposable database. Synthetic key registration only: both grant versions are revoked, cursor reaches 2, and exact replay is a no-op. No deployed transport, identity or throughput SLO is implied.

Final osstack task `task_6026df32` passes the PA database suite and two-database Alpha conformance with PYTHONOPTIMIZE=1 in the outer environment. Deferred-constraint negative tests reject head-only increments and revoked-state changes without events. Superuser DDL bypass is outside these invariants; production still requires dedicated least-privilege roles.
