import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

async function sendTelegram(token: string, chatId: number, message: string) {
  const response = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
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
  let stage = "initialization";
  try {
    stage = "user_auth";
    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Не удалось проверить пользователя." }, 401);

    stage = "service_client";
    const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const body = await req.json();
    const requestId = body?.requestId;
    if (typeof requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(requestId)) return json({ error: "Некорректный запрос." }, 400);

    stage = "read_request";
    const { data: request, error: requestError } = await admin.from("public_name_requests")
      .select("id,customer_id,requested_name,status,rejection_reason")
      .eq("id", requestId).maybeSingle();
    if (requestError) throw requestError;
    if (!request) return json({ error: "Запрос имени не найден." }, 404);

    stage = "read_caller";
    const { data: caller, error: callerError } = await admin.from("profiles")
      .select("role").eq("id", userData.user.id).single();
    if (callerError) throw callerError;
    const isOwner = caller.role === "owner";

    let recipientId = "";
    let chatId: number | null = null;
    let title = "";
    let message = "";
    let eventKey = "";

    if (body?.action === "request") {
      stage = "prepare_owner_notice";
      if (request.customer_id !== userData.user.id || request.status !== "pending" || isOwner) {
        return json({ error: "Доступ к запросу запрещён." }, 403);
      }
      const [{ data: owner, error: ownerError }, { data: customer, error: customerError }] = await Promise.all([
        admin.from("profiles").select("id,telegram_chat_id").eq("role", "owner").maybeSingle(),
        admin.from("profiles").select("display_name,telegram_username").eq("id", request.customer_id).single(),
      ]);
      if (ownerError) throw ownerError;
      if (customerError) throw customerError;
      if (!owner?.id) return json({ error: "Владелец не найден." }, 500);
      recipientId = owner.id;
      chatId = owner.telegram_chat_id ? Number(owner.telegram_chat_id) : null;
      title = "Новое имя ожидает проверки";
      message = [
        "Покупатель отправил публичное имя для «Счастливой копилки».",
        "Имя: " + request.requested_name,
        "Покупатель: " + (customer.display_name || "Пользователь Telegram"),
        customer.telegram_username ? "Telegram: @" + customer.telegram_username : "Telegram username не указан",
        "Откройте панель владельца → Модерация имён.",
      ].join("\n");
      eventKey = "public_name_request:" + request.id + ":pending";
    } else if (body?.action === "decision") {
      stage = "prepare_customer_notice";
      if (!isOwner || !["approved", "rejected"].includes(request.status)) {
        return json({ error: "Доступ к уведомлению запрещён." }, 403);
      }
      const { data: customer, error: customerError } = await admin.from("profiles")
        .select("id,telegram_chat_id").eq("id", request.customer_id).single();
      if (customerError) throw customerError;
      recipientId = customer.id;
      chatId = customer.telegram_chat_id ? Number(customer.telegram_chat_id) : null;
      title = request.status === "approved" ? "Публичное имя одобрено" : "Публичное имя отклонено";
      message = request.status === "approved"
        ? ["🎉 ИМЯ ДЛЯ РОЗЫГРЫШЕЙ ОДОБРЕНО", "", "Ваше публичное имя:", "«" + request.requested_name + "»", "", "Теперь это имя будет использоваться в результатах розыгрышей «Счастливой копилки».", "Спасибо за участие!"].join("\n")
        : ["Имя для розыгрышей не прошло модерацию", "", "Отправленное имя:", "«" + request.requested_name + "»", "", "Причина:", request.rejection_reason || "Причина не указана.", "", "Вы можете исправить имя и отправить новый запрос в профиле T2 Giga → «Имя для розыгрышей»."].join("\n");
      eventKey = "public_name_request:" + request.id + ":" + request.status;
    } else {
      return json({ error: "Неизвестное действие." }, 400);
    }

    stage = "in_app_notification";
    let inAppSaved = false;
    try {
      const { error: notificationError } = await admin.from("notifications").upsert({
        user_id: recipientId,
        event_type: "public_name",
        event_key: eventKey,
        title,
        body: message,
        telegram_delivery_status: chatId && botToken ? "pending" : "not_linked",
      }, { onConflict: "event_key", ignoreDuplicates: true });
      if (notificationError) throw notificationError;
      inAppSaved = true;
    } catch (notificationError) {
      console.error("notify-public-name in-app notification failed: " + JSON.stringify({
        message: notificationError instanceof Error ? notificationError.message : String(notificationError),
        code: (notificationError as { code?: unknown })?.code,
        details: (notificationError as { details?: unknown })?.details,
        hint: (notificationError as { hint?: unknown })?.hint,
      }));
    }

    if (!chatId) return json({ ok: true, delivery: "not_linked", in_app: inAppSaved ? "saved" : "failed" });
    if (!botToken) return json({ ok: true, delivery: "failed", in_app: inAppSaved ? "saved" : "failed" });

    stage = "telegram_delivery";
    try {
      await sendTelegram(botToken, chatId, message);
      if (inAppSaved) {
        const { error: updateError } = await admin.from("notifications")
          .update({ telegram_delivery_status: "sent" }).eq("event_key", eventKey);
        if (updateError) console.error("notify-public-name delivery status update failed: " + updateError.message);
      }
      return json({ ok: true, delivery: "sent", in_app: inAppSaved ? "saved" : "failed" });
    } catch (deliveryError) {
      if (inAppSaved) {
        const { error: updateError } = await admin.from("notifications")
          .update({ telegram_delivery_status: "failed" }).eq("event_key", eventKey);
        if (updateError) console.error("notify-public-name delivery status update failed: " + updateError.message);
      }
      throw deliveryError;
    }
  } catch (error) {
    const detail = error && typeof error === "object"
      ? JSON.stringify({
          name: (error as { name?: unknown }).name,
          message: (error as { message?: unknown }).message,
          code: (error as { code?: unknown }).code,
          details: (error as { details?: unknown }).details,
          hint: (error as { hint?: unknown }).hint,
        })
      : error instanceof Error ? error.message : String(error);
    console.error("notify-public-name failed at " + stage + ": " + detail);
    return json({ error: "Не удалось отправить уведомление." }, 500);
  }
});
