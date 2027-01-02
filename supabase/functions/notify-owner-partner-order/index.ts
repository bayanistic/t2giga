import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]!);
}

async function sendTelegram(token: string, chatId: number, message: string) {
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: message, parse_mode: "HTML", disable_web_page_preview: true }),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error("Telegram delivery failed");
}

async function deliver(
  admin: ReturnType<typeof createClient<any>>,
  token: string | undefined,
  orderId: string,
  audience: "owner" | "buyer",
  chatId: number | null,
  message: string,
) {
  const statusField = audience === "owner" ? "owner_telegram_delivery_status" : "buyer_telegram_delivery_status";
  const errorField = audience === "owner" ? "owner_telegram_error" : "buyer_telegram_error";
  const sentField = audience === "owner" ? "owner_telegram_sent_at" : "buyer_telegram_sent_at";
  const { data: claimed, error: claimError } = await admin.rpc("claim_partner_order_telegram_delivery", {
    p_order_id: orderId,
    p_audience: audience,
  });
  if (claimError) throw claimError;
  if (!claimed) {
    const { data, error } = await admin.from("partner_orders")
      .select(statusField).eq("id", orderId).single();
    if (error) throw error;
    const state = (data as Record<string, unknown> | null)?.[statusField];
    return state === "sent" ? "already_sent"
      : state === "failed" ? "failed"
      : state === "not_linked" ? "not_linked"
      : state === "sending" ? "already_processing" : "pending";
  }
  if (!chatId) {
    const { error } = await admin.from("partner_orders").update({
      [statusField]: "not_linked",
      [errorField]: audience === "owner"
        ? "Владелец ещё не подключил Telegram-бота командой /start."
        : "Покупатель ещё не подключил Telegram-бота командой /start.",
    }).eq("id", orderId);
    if (error) throw error;
    return "not_linked";
  }
  if (!token) {
    const { error } = await admin.from("partner_orders").update({
      [statusField]: "failed", [errorField]: "Не удалось отправить уведомление.",
    }).eq("id", orderId);
    if (error) throw error;
    return "failed";
  }
  try {
    await sendTelegram(token, chatId, message);
    const { error } = await admin.from("partner_orders").update({
      [statusField]: "sent", [errorField]: null, [sentField]: new Date().toISOString(),
    }).eq("id", orderId);
    if (error) throw error;
    return "sent";
  } catch {
    const { error } = await admin.from("partner_orders").update({
      [statusField]: "failed", [errorField]: "Не удалось отправить уведомление.",
    }).eq("id", orderId);
    if (error) throw error;
    return "failed";
  }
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
  const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

  try {
    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Не удалось проверить пользователя." }, 401);

    const body = await req.json();
    const orderId = typeof body?.orderId === "string" ? body.orderId : "";
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) return json({ error: "Некорректный заказ." }, 400);

    const [{ data: order, error: orderError }, { data: caller, error: callerError }] = await Promise.all([
      admin.from("partner_orders")
        .select("id,customer_id,public_number,partner_name,offer_title,amount_kopecks,status,owner_telegram_delivery_status,buyer_telegram_delivery_status")
        .eq("id", orderId).maybeSingle(),
      admin.from("profiles").select("role").eq("id", userData.user.id).maybeSingle(),
    ]);
    if (orderError || callerError) throw orderError || callerError;
    if (!order) return json({ error: "Заказ не найден." }, 404);
    const isOwner = caller?.role === "owner";
    if (!isOwner && order.customer_id !== userData.user.id) return json({ error: "Заказ не найден." }, 404);
    if (order.status !== "reserved") return json({ ok: true, owner_delivery: "superseded", buyer_delivery: "superseded" });

    const [{ data: owner, error: ownerError }, { data: buyer, error: buyerError }] = await Promise.all([
      admin.from("profiles").select("telegram_chat_id").eq("role", "owner").maybeSingle(),
      admin.from("profiles").select("telegram_chat_id").eq("id", order.customer_id).single(),
    ]);
    if (ownerError || buyerError) throw ownerError || buyerError;

    const number = `PRM-${String(order.public_number).padStart(6, "0")}`;
    const offer = `${escapeHtml(order.partner_name)} — ${escapeHtml(order.offer_title)}`;
    const amount = `${(Number(order.amount_kopecks) / 100).toLocaleString("ru-RU")} ₽`;
    const ownerMessage = [
      "<b>Новый заказ партнёрского промокода</b>", "",
      `Заказ: ${number}`, `Предложение: ${offer}`, `Сумма: ${amount}`, "",
      "Покупатель оформил заказ. После подтверждения оплаты отправьте ему промокод вручную в личные сообщения.",
    ].join("\n");
    const buyerMessage = [
      "<b>Заказ партнёрского промокода создан</b>", "",
      `Заказ: ${number}`, `Предложение: ${offer}`, `Сумма: ${amount}`, "",
      "Владелец получил уведомление и свяжется с вами для согласования оплаты. После подтверждения оплаты он отправит промокод в личные сообщения Telegram.",
    ].join("\n");

    const [ownerDelivery, buyerDelivery] = await Promise.all([
      deliver(admin, botToken, orderId, "owner", owner?.telegram_chat_id ? Number(owner.telegram_chat_id) : null, ownerMessage),
      deliver(admin, botToken, orderId, "buyer", buyer?.telegram_chat_id ? Number(buyer.telegram_chat_id) : null, buyerMessage),
    ]);
    return json({ ok: true, owner_delivery: ownerDelivery, buyer_delivery: buyerDelivery });
  } catch {
    console.error("notify-owner-partner-order: internal error");
    return json({ error: "Не удалось отправить уведомление. Попробуйте позже." }, 500);
  }
});
