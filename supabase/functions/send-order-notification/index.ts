import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

async function sendTelegram(token: string, chatId: number, text: string) {
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text }),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.description || "Telegram API error");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  }});
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const authorization = req.headers.get("Authorization");
  if (!authorization) return json({ error: "Требуется авторизация." }, 401);

  try {
    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Не удалось проверить пользователя." }, 401);
    const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: owner, error: ownerError } = await admin.from("profiles")
      .select("role").eq("id", userData.user.id).single();
    if (ownerError || owner?.role !== "owner") return json({ error: "Доступ только владельцу." }, 403);

    const body = await req.json();
    const orderId = body?.orderId;
    if (typeof orderId !== "string" || !/^[0-9a-f-]{36}$/i.test(orderId)) return json({ error: "Некорректный заказ." }, 400);
    const { data: notification, error: notificationError } = await admin.from("notifications")
      .select("id,user_id,order_id,order_status,title,body,telegram_delivery_status")
      .eq("order_id", orderId).eq("order_status", body?.status).order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (notificationError) throw notificationError;
    if (!notification) return json({ ok: true, delivery: "no_notification" });
    if (notification.telegram_delivery_status === "sent") return json({ ok: true, delivery: "already_sent" });

    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("telegram_chat_id").eq("id", notification.user_id).single();
    if (profileError) throw profileError;
    if (!profile.telegram_chat_id) {
      await admin.from("notifications").update({
        telegram_delivery_status: "not_linked", telegram_error: "Покупатель ещё не подключил Telegram-бота.",
      }).eq("id", notification.id);
      return json({ ok: true, delivery: "not_linked" });
    }
    if (!botToken) throw new Error("TELEGRAM_BOT_TOKEN is not configured.");
    try {
      await sendTelegram(botToken, Number(profile.telegram_chat_id),
        `T2 Giga\n${notification.title}\n\n${notification.body}`);
      await admin.from("notifications").update({
        telegram_delivery_status: "sent", telegram_error: null,
      }).eq("id", notification.id);
      return json({ ok: true, delivery: "sent" });
    } catch (sendError) {
      const message = sendError instanceof Error ? sendError.message : "Telegram delivery failed";
      await admin.from("notifications").update({
        telegram_delivery_status: "failed", telegram_error: "Не удалось отправить уведомление.",
      }).eq("id", notification.id);
      return json({ ok: true, delivery: "failed", message: "Статус сохранён, но Telegram не доставил сообщение." });
    }
  } catch (error) {
    console.error("send-order-notification: internal error");
    return json({ error: "Не удалось выполнить операцию. Попробуйте позже." }, 500);
  }
});
