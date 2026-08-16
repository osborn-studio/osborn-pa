// scripts/dev-mock-supabase.mjs — 本地视觉验证用 mock Supabase Auth 服务器。
// 仅用于开发环境绕过登录看 UI（配合 .env.local 的 NEXT_PUBLIC_SUPABASE_URL
// 指向 http://localhost:54399）。不进生产构建路径。
import http from "node:http";

const USER = {
  id: "00000000-0000-0000-0000-000000000001",
  aud: "authenticated",
  role: "authenticated",
  email: "dev@localhost",
  email_confirmed_at: new Date().toISOString(),
  phone: "",
  confirmed_at: new Date().toISOString(),
  last_sign_in_at: new Date().toISOString(),
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: { name: "Dev" },
  identities: [],
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

const server = http.createServer((req, res) => {
  const cors = {
    "Access-Control-Allow-Origin": req.headers.origin || "*",
    "Access-Control-Allow-Credentials": "true",
    // 回显预检请求头（credentials 模式下不能用 *）
    "Access-Control-Allow-Headers":
      req.headers["access-control-request-headers"] ||
      "authorization, apikey, content-type, x-client-info, x-supabase-api-version",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Max-Age": "86400",
  };
  const send = (status, body) => {
    res.writeHead(status, { "Content-Type": "application/json", ...cors });
    res.end(JSON.stringify(body));
  };
  if (req.method === "OPTIONS") return send(200, {});
  const url = req.url || "";
  console.log(`[mock-supabase] ${req.method} ${url}`);
  if (url.startsWith("/auth/v1/user")) return send(200, USER);
  if (url.startsWith("/auth/v1/token")) {
    return send(200, {
      access_token: "mock-access-token",
      refresh_token: "mock-refresh-token",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: USER,
    });
  }
  if (url.startsWith("/auth/v1/logout")) return send(204, {});
  return send(404, { message: "mock: not found" });
});

server.listen(54399, () => console.log("[mock-supabase] listening on http://localhost:54399"));
