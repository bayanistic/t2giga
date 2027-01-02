import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

async function sendTelegram(token: string, chatId: number, message: string) {
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: message, parse_mode: "HTML", disable_web_page_preview: true }),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error("Telegram delivery failed");
}

const escapeHtml = (value: string) => value.replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const authorization = req.headers.get("Authorization");
  if (!authorization) return json({ error: "Требуется авторизация." }, 401);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
  let claimedId: string | null = null;

  try {
    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Не удалось проверить пользователя." }, 401);
    const { data: owner, error: ownerError } = await admin.from("profiles").select("role").eq("id", userData.user.id).single();
    if (ownerError || owner?.role !== "owner") return json({ error: "Доступ только владельцу." }, 403);

    const body = await req.json();
    const orderId = typeof body?.orderId === "string" ? body.orderId : "";
    const status = typeof body?.status === "string" ? body.status : "";
    if (!/^[0-9a-f-]{36}$/i.test(orderId) || !status) return json({ error: "Некорректный заказ." }, 400);

    const { data: order, error: orderError } = await admin.from("partner_orders")
      .select("id,customer_id,public_number,partner_name,offer_title,status")
      .eq("id", orderId).maybeSingle();
    if (orderError) throw orderError;
    if (!order || order.status !== status) return json({ ok: true, delivery: "superseded" });

    const eventKey = `partner-order:${order.id}:${status}`;
    const { data: notification, error: notificationError } = await admin.from("notifications")
      .select("id,user_id,title,body,telegram_delivery_status")
      .eq("event_key", eventKey).maybeSingle();
    if (notificationError) throw notificationError;
    if (!notification) return json({ ok: true, delivery: "no_notification" });
    if (notification.telegram_delivery_status === "sent") return json({ ok: true, delivery: "already_sent" });

    const { data: claimed, error: claimError } = await admin.rpc("claim_notification_telegram_delivery", { p_notification_id: notification.id });
    if (claimError) throw claimError;
    if (!claimed) {
      const { data: latest, error: latestError } = await admin.from("notifications")
        .select("telegram_delivery_status").eq("id", notification.id).single();
      if (latestError) throw latestError;
      const delivery = latest.telegram_delivery_status === "sent" ? "already_sent"
        : latest.telegram_delivery_status === "superseded" ? "superseded" : "already_processing";
      return json({ ok: true, delivery });
    }
    claimedId = notification.id;

    const saveDeliveryState = async (deliveryStatus: string, deliveryError: string | null) => {
      const { error } = await admin.from("notifications").update({
        telegram_delivery_status: deliveryStatus,
        telegram_error: deliveryError,
      }).eq("id", notification.id);
      if (error) throw error;
      claimedId = null;
    };

    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("telegram_chat_id").eq("id", notification.user_id).single();
    if (profileError) throw profileError;
    if (!profile.telegram_chat_id) {
      await saveDeliveryState("not_linked", "Покупатель ещё не подключил Telegram-бота.");
      return json({ ok: true, delivery: "not_linked" });
    }
    if (!botToken) throw new Error("Telegram bot is not configured.");

    try {
      await sendTelegram(botToken, Number(profile.telegram_chat_id),
        `T2 Giga\n<b>${escapeHtml(notification.title)}</b>\n\n${escapeHtml(notification.body)}`);
    } catch {
      await saveDeliveryState("failed", "Не удалось отправить уведомление.");
      return json({ ok: true, delivery: "failed" });
    }
    await saveDeliveryState("sent", null);
    return json({ ok: true, delivery: "sent" });
  } catch {
    if (claimedId) {
      const { error } = await admin.from("notifications").update({
        telegram_delivery_status: "failed", telegram_error: "Не удалось отправить уведомление.",
      }).eq("id", claimedId);
      if (error) console.error("send-partner-order-notification: failed to release delivery claim");
    }
    console.error("send-partner-order-notification: internal error");
    return json({ error: "Не удалось выполнить операцию. Попробуйте позже." }, 500);
  }
});
