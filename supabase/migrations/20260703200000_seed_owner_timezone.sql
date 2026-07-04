-- Blueprint v2 PR6 — 固化 owner 时区设置。此前 Asia/Shanghai 硬编码在
-- ~14 个调用点；现在读 user_settings('timezone')，这里把 owner 的值落库。
-- jsonb 字符串值，与 apps/web/app/api/lib/user-settings.js 的读取约定一致。

insert into user_settings (user_id, key, value)
values ('9f250d89-20be-47bc-9e69-2d8e64ee88e9', 'timezone', '"Asia/Shanghai"'::jsonb)
on conflict (user_id, key) do nothing;
