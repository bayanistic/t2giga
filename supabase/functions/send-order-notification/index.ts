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
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true }),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.description || "Telegram API error");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const authorization = req.headers.get("Authorization");
  if (!authorization) return json({ error: "Требуется авторизация." }, 401);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  let admin: ReturnType<typeof createClient<any>> | null = null;
  let claimedNotificationId: string | null = null;

  try {
    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Не удалось проверить пользователя." }, 401);
    admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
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

    const { data: claimed, error: claimError } = await admin.rpc("claim_notification_telegram_delivery", {
      p_notification_id: notification.id,
    });
    if (claimError) throw claimError;
    if (!claimed) {
      const { data: latestNotification, error: latestError } = await admin.from("notifications")
        .select("telegram_delivery_status").eq("id", notification.id).single();
      if (latestError) throw latestError;
      if (latestNotification.telegram_delivery_status === "superseded") {
        return json({ ok: true, delivery: "superseded" });
      }
      if (latestNotification.telegram_delivery_status === "sent") {
        return json({ ok: true, delivery: "already_sent" });
      }
      return json({ ok: true, delivery: "already_processing" });
    }
    claimedNotificationId = notification.id;

    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("telegram_chat_id").eq("id", notification.user_id).single();
    if (profileError) throw profileError;
    if (!profile.telegram_chat_id) {
      const { error } = await admin.from("notifications").update({
        telegram_delivery_status: "not_linked", telegram_error: "Покупатель ещё не подключил Telegram-бота.",
      }).eq("id", notification.id);
      if (error) throw error;
      claimedNotificationId = null;
      return json({ ok: true, delivery: "not_linked" });
    }
    if (!botToken) throw new Error("Telegram bot is not configured.");

    // Re-check the order immediately before the external Telegram call.
    // The claim RPC protects against stale status at claim time; this second check
    // narrows the race window if the owner changes the order while this function runs.
    const { data: currentOrder, error: currentOrderError } = await admin.from("orders")
      .select("status").eq("id", orderId).single();
    if (currentOrderError) throw currentOrderError;
    if (currentOrder.status !== notification.order_status) {
      const { error: supersededError } = await admin.from("notifications").update({
        telegram_delivery_status: "superseded",
        telegram_error: "Notification superseded by a newer order status.",
      }).eq("id", notification.id).eq("telegram_delivery_status", "sending");
      if (supersededError) throw supersededError;
      claimedNotificationId = null;
      return json({ ok: true, delivery: "superseded" });
    }

    try {
      const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const supportLink = notification.order_status === "awaiting_payment"
        ? "\n\n<a href=\"https://t.me/T2_Giga?direct\">Написать в поддержку</a>"
        : "";
      await sendTelegram(botToken, Number(profile.telegram_chat_id),
        `T2 Giga\n${escapeHtml(notification.title)}\n\n${escapeHtml(notification.body)}${supportLink}`);
    } catch (sendError) {
      const { error } = await admin.from("notifications").update({
        telegram_delivery_status: "failed", telegram_error: "Не удалось отправить уведомление.",
      }).eq("id", notification.id);
      if (error) throw error;
      claimedNotificationId = null;
      return json({ ok: true, delivery: "failed", message: "Статус сохранён, но Telegram не доставил сообщение." });
    }

    const { error: sentError } = await admin.from("notifications").update({
      telegram_delivery_status: "sent", telegram_error: null,
    }).eq("id", notification.id);
    if (sentError) throw sentError;
    claimedNotificationId = null;
    return json({ ok: true, delivery: "sent" });
  } catch (error) {
    if (admin && claimedNotificationId) {
      const { error: updateError } = await admin.from("notifications").update({
        telegram_delivery_status: "failed", telegram_error: "Не удалось отправить уведомление.",
      }).eq("id", claimedNotificationId);
      if (updateError) console.error("Internal diagnostic update failed.");
    }
    console.error("send-order-notification: internal error");
    return json({ error: "Не удалось выполнить операцию. Попробуйте позже." }, 500);
  }
});
