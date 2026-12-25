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
    body: JSON.stringify({ chat_id: chatId, text: message }),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.description || "Telegram API error");
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]!);
}

async function sendBuyerTelegram(token: string, chatId: number, message: string) {
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: message,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    }),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.description || "Telegram API error");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const authorization = req.headers.get("Authorization");
  if (!authorization) return json({ error: "Требуется авторизация." }, 401);

  let alertClaimed = false;
  let alertOrderId: string | null = null;
  let admin: ReturnType<typeof createClient> | null = null;
  try {
    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: authorization } },
    });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Не удалось проверить пользователя." }, 401);

    const body = await req.json();
    const orderId = body?.orderId;
    alertOrderId = typeof orderId === "string" ? orderId : null;
    if (typeof orderId !== "string" || !/^[0-9a-f-]{36}$/i.test(orderId)) {
      return json({ error: "Некорректный заказ." }, 400);
    }

    admin = createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: order, error: orderError } = await admin.from("orders")
      .select("id,customer_id,supplier_id,gigabytes,public_number,amount_kopecks,original_amount_kopecks,discount_kopecks,promo_code_id,status")
      .eq("id", orderId).maybeSingle();
    if (orderError) throw orderError;
    if (!order || order.customer_id !== userData.user.id) {
      return json({ error: "Заказ не найден или не принадлежит пользователю." }, 404);
    }

    // Atomically claim a new alert or retry a failed/abandoned attempt.
    const { data: claimed, error: claimError } = await admin.rpc("claim_owner_order_alert", { p_order_id: orderId });
    if (claimError) throw claimError;
    if (!claimed) return json({ ok: true, delivery: "already_processed" });
    alertClaimed = true;

    const [{ data: owner, error: ownerError }, { data: buyer, error: buyerError }, { data: supplier, error: supplierError }] =
      await Promise.all([
        admin.from("profiles").select("telegram_chat_id").eq("role", "owner").maybeSingle(),
        admin.from("profiles").select("display_name,telegram_username,telegram_id,telegram_chat_id").eq("id", order.customer_id).single(),
        admin.from("suppliers").select("name").eq("id", order.supplier_id).single(),
      ]);
    if (ownerError) throw ownerError;
    if (buyerError) throw buyerError;
    if (supplierError) throw supplierError;

    if (!owner?.telegram_chat_id) {
      const { error: notLinkedError } = await admin.from("owner_order_alerts").update({
        telegram_delivery_status: "not_linked",
        telegram_error: "Владелец ещё не подключил Telegram-бота командой /start.",
      }).eq("order_id", orderId);
      if (notLinkedError) throw notLinkedError;
      alertClaimed = false;
      return json({ ok: true, delivery: "not_linked" });
    }
    if (!botToken) throw new Error("TELEGRAM_BOT_TOKEN is not configured.");

    let promoCode = "";
    if (order.promo_code_id) {
      const { data: promo, error: promoError } = await admin.from("promo_codes")
        .select("code").eq("id", order.promo_code_id).maybeSingle();
      if (promoError) throw promoError;
      promoCode = promo?.code ?? "";
    }
    const buyerName = buyer.display_name || (buyer.telegram_id ? `Telegram ${buyer.telegram_id}` : "Покупатель");
    const username = buyer.telegram_username ? `@ ${buyer.telegram_username.replace(/^@/, "")}`.replace("@ ", "@") : "не указан";
    const original = Number(order.original_amount_kopecks ?? order.amount_kopecks);
    const discount = Number(order.discount_kopecks ?? 0);
    const orderNumber = `ORD-${String(order.public_number).padStart(6, "0")}`;
    const lines = [
      "Новый заказ",
      "",
      `Заказ ${orderNumber} на ${order.gigabytes} ГБ — зарезервирован.`,
      "",
      `Покупатель: ${buyerName}`,
      `Telegram: ${username}`,
      `Поставщик: ${supplier.name}`,
      `Сумма: ${(Number(order.amount_kopecks) / 100).toLocaleString("ru-RU")} ₽`,
      promoCode ? `Промокод: ${promoCode}` : "",
      discount > 0 ? `Скидка: ${(discount / 100).toLocaleString("ru-RU")} ₽ (до скидки ${(original / 100).toLocaleString("ru-RU")} ₽)` : "",
    ].filter(Boolean);

    await sendTelegram(botToken, Number(owner.telegram_chat_id), lines.join("\n"));
    const { error: sentUpdateError } = await admin.from("owner_order_alerts").update({
      telegram_delivery_status: "sent", telegram_error: null, sent_at: new Date().toISOString(),
    }).eq("order_id", orderId);
    if (sentUpdateError) throw sentUpdateError;
    alertClaimed = false;

    // Buyer notification is independent from the owner's alert and never changes order state.
    let buyerDelivery = "not_linked";
    if (buyer.telegram_chat_id) {
      const buyerLines = [
        "Изменение статуса заказа",
        "",
        `Заказ ORD-${String(order.public_number).padStart(6, "0")} на ${order.gigabytes} ГБ — принят.`,
        "",
        "Владелец свяжется с вами для согласования оплаты и передачи гигабайтов.",
        `Поставщик: ${escapeHtml(supplier.name)}`,
        `Сумма: ${(Number(order.amount_kopecks) / 100).toLocaleString("ru-RU")} ₽`,
        promoCode ? `Промокод: ${escapeHtml(promoCode)}` : "",
        discount > 0 ? `Скидка: ${(discount / 100).toLocaleString("ru-RU")} ₽` : "",
        '<a href="https://t.me/T2_Giga?direct">Связаться с владельцем</a>',
      ].filter(Boolean);
      try {
        await sendBuyerTelegram(botToken, Number(buyer.telegram_chat_id), buyerLines.join("\n"));
        buyerDelivery = "sent";
      } catch (buyerError) {
        buyerDelivery = "failed";
        console.error("Buyer new-order Telegram notification failed:", buyerError);
      }
    }
    return json({ ok: true, owner_delivery: "sent", buyer_delivery: buyerDelivery });
  } catch (error) {
    if (alertClaimed && admin) {
      const { error: failedUpdateError } = await admin.from("owner_order_alerts").update({
        telegram_delivery_status: "failed",
        telegram_error: error instanceof Error ? error.message.slice(0, 500) : "Notification error",
      }).eq("order_id", alertOrderId ?? "");
      if (failedUpdateError) console.error("owner order alert failure update:", failedUpdateError);
    }
    const details = error && typeof error === "object"
      ? {
          message: "message" in error ? String(error.message) : null,
          code: "code" in error ? String(error.code) : null,
          details: "details" in error ? String(error.details) : null,
          hint: "hint" in error ? String(error.hint) : null,
        }
      : { message: String(error) };
    console.error("notify-owner-new-order details:", JSON.stringify(details));
    return json({ error: details.message ?? "Notification error", details }, 500);
  }
});
