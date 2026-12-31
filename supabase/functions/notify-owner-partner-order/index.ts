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
      admin.from("partner_orders").select("id,customer_id,public_number,partner_name,offer_title,amount_kopecks,status,owner_telegram_delivery_status").eq("id", orderId).maybeSingle(),
      admin.from("profiles").select("role").eq("id", userData.user.id).maybeSingle(),
    ]);
    if (orderError || callerError) throw orderError || callerError;
    if (!order) return json({ error: "Заказ не найден." }, 404);
    const isOwner = caller?.role === "owner";
    if (!isOwner && order.customer_id !== userData.user.id) return json({ error: "Заказ не найден." }, 404);
    if (order.status !== "reserved") return json({ ok: true, owner_delivery: "superseded" });

    const current = order.owner_telegram_delivery_status;
    if (current === "sent") return json({ ok: true, owner_delivery: "already_sent" });
    if (current === "sending") return json({ ok: true, owner_delivery: "already_processing" });

    const { data: claimedRows, error: claimError } = await admin.from("partner_orders")
      .update({ owner_telegram_delivery_status: "sending", owner_telegram_error: null })
      .eq("id", orderId).eq("status", "reserved")
      .in("owner_telegram_delivery_status", ["pending", "failed", "not_linked"])
      .select("id");
    if (claimError) throw claimError;
    if (!claimedRows?.length) {
      const { data: latest, error: latestError } = await admin.from("partner_orders")
        .select("owner_telegram_delivery_status").eq("id", orderId).single();
      if (latestError) throw latestError;
      return json({ ok: true, owner_delivery: latest.owner_telegram_delivery_status === "sent" ? "already_sent" : "already_processing" });
    }

    const { data: owner, error: ownerError } = await admin.from("profiles")
      .select("telegram_chat_id").eq("role", "owner").maybeSingle();
    if (ownerError) throw ownerError;
    if (!owner?.telegram_chat_id) {
      await admin.from("partner_orders").update({
        owner_telegram_delivery_status: "not_linked",
        owner_telegram_error: "Владелец ещё не подключил Telegram-бота командой /start.",
      }).eq("id", orderId);
      return json({ ok: true, owner_delivery: "not_linked" });
    }
    if (!botToken) throw new Error("Telegram bot is not configured.");

    const { data: buyer, error: buyerError } = await admin.from("profiles")
      .select("display_name,telegram_username,telegram_id").eq("id", order.customer_id).single();
    if (buyerError) throw buyerError;
    const buyerName = buyer.display_name || (buyer.telegram_id ? `Telegram ${buyer.telegram_id}` : "Покупатель");
    const username = buyer.telegram_username ? `@${buyer.telegram_username.replace(/^@/, "")}` : "не указан";
    const message = [
      "<b>Новый заказ партнёрского промокода</b>",
      "",
      `Заказ: PRM-${String(order.public_number).padStart(6, "0")}`,
      `Предложение: ${escapeHtml(order.partner_name)} — ${escapeHtml(order.offer_title)}`,
      `Сумма: ${(Number(order.amount_kopecks) / 100).toLocaleString("ru-RU")} ₽`,
      "",
      `Покупатель: ${escapeHtml(buyerName)}`,
      `Telegram: ${escapeHtml(username)}`,
      "",
      "После оплаты отправьте покупателю промокод вручную в личные сообщения.",
    ].join("\n");

    try {
      await sendTelegram(botToken, Number(owner.telegram_chat_id), message);
      await admin.from("partner_orders").update({
        owner_telegram_delivery_status: "sent", owner_telegram_error: null,
        owner_telegram_sent_at: new Date().toISOString(),
      }).eq("id", orderId);
      return json({ ok: true, owner_delivery: "sent" });
    } catch {
      await admin.from("partner_orders").update({
        owner_telegram_delivery_status: "failed",
        owner_telegram_error: "Не удалось отправить уведомление.",
      }).eq("id", orderId);
      return json({ ok: true, owner_delivery: "failed" });
    }
  } catch {
    console.error("notify-owner-partner-order: internal error");
    return json({ error: "Не удалось отправить уведомление. Попробуйте позже." }, 500);
  }
});
