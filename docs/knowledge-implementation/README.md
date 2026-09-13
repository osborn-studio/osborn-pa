# Knowledge implementation

User authorized implementation with osstack on 2026-09-13. Base: 27a394f9f7a34a93dad014a01528e30910f50a14. Original design evidence lives in the main checkout research/implementation-blueprint-2026-09-13. Documents are specifications, not proof of implementation or deployment.

The two pre-existing Life Horizon tasks were moved to .osstack/deferred-tasks in this branch only to avoid executing unrelated historical tasks. They are deferred, not completed.

Implementation order: baseline and contracts; fixed scoring adapter and queue rules; transactional capture and immutable revisions; worker; authenticated reader and collection activity; sources and media subject to actual capability tests. All release gates require recorded results.

Pending external facts: target phone/OS, provider/source cost approval, real share payloads, staging target. No production changes have been made.
