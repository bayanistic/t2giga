import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  }});
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const token = Deno.env.get("TELEGRAM_BOT_TOKEN");
    const secret = Deno.env.get("TELEGRAM_WEBHOOK_SECRET");
    if (!token || !secret || !anonKey) return json({ error: "Не заданы секреты Telegram или Supabase." }, 503);
    const authorization = req.headers.get("Authorization");
    if (!authorization) return json({ error: "Требуется вход владельца." }, 401);
    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Не удалось проверить пользователя." }, 401);
    const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("role").eq("id", userData.user.id).single();
    if (profileError || profile?.role !== "owner") return json({ error: "Доступ только владельцу." }, 403);

    const webhookUrl = `${url}/functions/v1/telegram-webhook`;
    const body = await req.json().catch(() => ({}));
    if (body?.action === "status") {
      const statusResponse = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`);
      const statusResult = await statusResponse.json();
      if (!statusResponse.ok || !statusResult.ok) throw new Error(statusResult.description || "Telegram getWebhookInfo failed");
      const connected = statusResult.result?.url === webhookUrl;
      return json({
        ok: true,
        connected,
        message: connected ? "Webhook Telegram подключён." : "Webhook Telegram не подключён.",
        lastError: statusResult.result?.last_error_message ?? null,
      });
    }
    const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: webhookUrl,
        secret_token: secret,
        allowed_updates: ["message"],
        drop_pending_updates: false,
      }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.description || "Telegram setWebhook failed");
    return json({ ok: true, message: "Webhook Telegram успешно подключён." });
  } catch (error) {
    console.error("telegram-webhook-setup:", error);
    return json({ error: error instanceof Error ? error.message : "Ошибка подключения webhook." }, 500);
  }
});
