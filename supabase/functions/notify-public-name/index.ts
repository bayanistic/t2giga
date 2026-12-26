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
    stage = "read_request";
    const body = await req.json();
    const requestId = body?.requestId;
    if (typeof requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(requestId)) return json({ error: "Некорректный запрос." }, 400);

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
    let chatId: number | null = null;
    let message = "";

    if (body?.action === "request") {
      stage = "prepare_owner_notice";
      if (request.customer_id !== userData.user.id || request.status !== "pending" || isOwner) {
        return json({ error: "Доступ к запросу запрещён." }, 403);
      }
      const [{ data: owner, error: ownerError }, { data: customer, error: customerError }] = await Promise.all([
        admin.from("profiles").select("telegram_chat_id").eq("role", "owner").maybeSingle(),
        admin.from("profiles").select("display_name,telegram_username").eq("id", request.customer_id).single(),
      ]);
      if (ownerError) throw ownerError;
      if (customerError) throw customerError;
      if (!owner?.telegram_chat_id) return json({ ok: true, delivery: "owner_not_linked" });
      chatId = Number(owner.telegram_chat_id);
      message = [
        "T2 Giga — запрос публичного имени",
        "",
        "Новое имя ожидает проверки в панели владельца.",
        "Имя: " + request.requested_name,
        "Покупатель: " + (customer.display_name || "Пользователь Telegram"),
        customer.telegram_username ? "Telegram: @" + customer.telegram_username : "Telegram username не указан",
        "ID пользователя: " + request.customer_id,
        "",
        "Откройте панель владельца → Модерация имён.",
      ].join("\n");
    } else if (body?.action === "decision") {
      stage = "prepare_customer_notice";
      if (!isOwner || !["approved", "rejected"].includes(request.status)) {
        return json({ error: "Доступ к уведомлению запрещён." }, 403);
      }
      const { data: customer, error: customerError } = await admin.from("profiles")
        .select("telegram_chat_id").eq("id", request.customer_id).single();
      if (customerError) throw customerError;
      if (!customer?.telegram_chat_id) return json({ ok: true, delivery: "customer_not_linked" });
      chatId = Number(customer.telegram_chat_id);
      message = request.status === "approved"
        ? ["T2 Giga", "", "Ваше публичное имя одобрено владельцем.", "", "Имя: " + request.requested_name, "Теперь оно будет использоваться в результатах «Счастливой копилки»."].join("\n")
        : ["T2 Giga", "", "Ваше публичное имя отклонено владельцем.", "", "Имя: " + request.requested_name, "Причина: " + (request.rejection_reason || "Не указана"), "", "Вы можете отправить другое имя в профиле T2 Giga."].join("\n");
    } else {
      return json({ error: "Неизвестное действие." }, 400);
    }

    stage = "telegram_delivery";
    if (!botToken) throw new Error("TELEGRAM_BOT_TOKEN is not configured.");
    await sendTelegram(botToken, chatId, message);
    return json({ ok: true, delivery: "sent" });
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
