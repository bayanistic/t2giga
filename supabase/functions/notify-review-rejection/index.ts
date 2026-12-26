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
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: message }),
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
  let admin: ReturnType<typeof createClient> | null = null;
  let claimedEventId: string | null = null;

  try {
    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Не удалось проверить пользователя." }, 401);
    admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: owner, error: ownerError } = await admin.from("profiles")
      .select("role").eq("id", userData.user.id).single();
    if (ownerError || owner?.role !== "owner") return json({ error: "Доступ только владельцу." }, 403);

    const body = await req.json();
    const eventId = body?.eventId;
    if (typeof eventId !== "string" || !/^[0-9a-f-]{36}$/i.test(eventId)) return json({ error: "Некорректное событие." }, 400);
    const { data: event, error: eventError } = await admin.from("review_rejection_events")
      .select("id,customer_id,order_id,reason,telegram_delivery_status")
      .eq("id", eventId).single();
    if (eventError || !event) return json({ error: "Событие отклонения не найдено." }, 404);
    if (event.telegram_delivery_status === "sent") return json({ ok: true, delivery: "already_sent" });

    const { data: claimed, error: claimError } = await admin.rpc("claim_review_rejection_telegram_delivery", {
      p_event_id: event.id,
    });
    if (claimError) throw claimError;
    if (!claimed) {
      const { data: currentEvent, error: currentEventError } = await admin.from("review_rejection_events")
        .select("telegram_delivery_status")
        .eq("id", event.id).single();
      if (currentEventError) throw currentEventError;
      const currentStatus = currentEvent?.telegram_delivery_status;
      if (currentStatus === "sent") return json({ ok: true, delivery: "already_sent" });
      if (currentStatus === "not_linked") return json({ ok: true, delivery: "not_linked", message: "Покупатель ещё не подключил Telegram-бота." });
      if (currentStatus === "failed") return json({ ok: true, delivery: "failed", message: "Предыдущая попытка отправки не удалась." });
      return json({ ok: true, delivery: "already_processing" });
    }
    claimedEventId = event.id;

    const { data: order, error: orderError } = await admin.from("orders")
      .select("public_number,gigabytes").eq("id", event.order_id).single();
    if (orderError) throw orderError;
    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("telegram_chat_id").eq("id", event.customer_id).single();
    if (profileError) throw profileError;
    if (!profile.telegram_chat_id) {
      const { error } = await admin.from("review_rejection_events").update({
        telegram_delivery_status: "not_linked", telegram_error: "Покупатель ещё не подключил Telegram-бота.",
      }).eq("id", event.id);
      if (error) throw error;
      claimedEventId = null;
      return json({ ok: true, delivery: "not_linked", message: "Покупатель ещё не подключил Telegram-бота." });
    }
    if (!botToken) throw new Error("Telegram bot is not configured.");

    try {
      await sendTelegram(botToken, Number(profile.telegram_chat_id), [
        "T2 Giga",
        "",
        "Изменение статуса отзыва",
        "",
        `Заказ ORD-${String(order.public_number).padStart(6, "0")} на ${order.gigabytes} ГБ — отзыв отклонён.`,
        "",
        "Отзыв не прошёл модерацию.",
        `Причина: ${event.reason}`,
      ].join("\n"));
    } catch (sendError) {
      const { error } = await admin.from("review_rejection_events").update({
        telegram_delivery_status: "failed", telegram_error: "Не удалось отправить уведомление.",
      }).eq("id", event.id);
      if (error) throw error;
      claimedEventId = null;
      return json({ ok: true, delivery: "failed", message: "Причина сохранена, но Telegram не доставил сообщение." });
    }

    const { error: sentError } = await admin.from("review_rejection_events").update({
      telegram_delivery_status: "sent", telegram_error: null,
    }).eq("id", event.id);
    if (sentError) throw sentError;
    claimedEventId = null;
    return json({ ok: true, delivery: "sent" });
  } catch (error) {
    if (admin && claimedEventId) {
      const { error: updateError } = await admin.from("review_rejection_events").update({
        telegram_delivery_status: "failed", telegram_error: "Не удалось отправить уведомление.",
      }).eq("id", claimedEventId);
      if (updateError) console.error("Internal diagnostic update failed.");
    }
    console.error("notify-review-rejection: internal error");
    return json({ error: "Не удалось выполнить операцию. Попробуйте позже." }, 500);
  }
});
