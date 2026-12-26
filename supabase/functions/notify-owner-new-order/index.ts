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
  if (!response.ok || !result.ok) throw new Error("Telegram delivery failed");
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
  if (!response.ok || !result.ok) throw new Error("Telegram buyer delivery failed");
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

  const admin = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  let ownerClaimed = false;
  let buyerClaimed = false;
  let orderId: string | null = null;

  try {
    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: authorization } },
    });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Не удалось проверить пользователя." }, 401);

    const body = await req.json();
    orderId = typeof body?.orderId === "string" ? body.orderId : null;
    if (!orderId || !/^[0-9a-f-]{36}$/i.test(orderId)) {
      return json({ error: "Некорректный заказ." }, 400);
    }

    const { data: order, error: orderError } = await admin.from("orders")
      .select("id,customer_id,supplier_id,gigabytes,public_number,amount_kopecks,original_amount_kopecks,discount_kopecks,promo_code_id,status")
      .eq("id", orderId).maybeSingle();
    if (orderError) throw orderError;
    if (!order) return json({ error: "Заказ не найден." }, 404);

    const { data: callerProfile, error: callerProfileError } = await admin.from("profiles")
      .select("role").eq("id", userData.user.id).maybeSingle();
    if (callerProfileError) throw callerProfileError;
    const callerIsOwner = callerProfile?.role === "owner";
    if (!callerIsOwner && order.customer_id !== userData.user.id) {
      return json({ error: "Заказ не найден или не принадлежит пользователю." }, 404);
    }

    // Initial-order alerts are only valid while the order remains in its reserved state.
    // Never let a manual retry resurrect an obsolete notice after a status transition.
    if (order.status !== "reserved") {
      return json({ ok: true, owner_delivery: "superseded", buyer_delivery: "superseded" });
    }

    // Owner and buyer deliveries have separate atomic claims and separate outcomes.
    const { data: ownerClaim, error: ownerClaimError } = await admin.rpc(
      "claim_owner_order_alert", { p_order_id: orderId },
    );
    if (ownerClaimError) throw ownerClaimError;
    ownerClaimed = ownerClaim === true;

    const { data: buyerClaim, error: buyerClaimError } = await admin.rpc(
      "claim_owner_order_buyer_delivery", { p_order_id: orderId },
    );
    if (buyerClaimError) throw buyerClaimError;
    buyerClaimed = buyerClaim === true;

    // If a claim was not acquired, report the persisted delivery state instead of
    // collapsing sent, failed, unlinked, and in-progress into one ambiguous result.
    let previousAlert: { telegram_delivery_status: string | null; buyer_telegram_delivery_status: string | null } | null = null;
    if (!ownerClaimed || !buyerClaimed) {
      const { data, error } = await admin.from("owner_order_alerts")
        .select("telegram_delivery_status,buyer_telegram_delivery_status")
        .eq("order_id", orderId).maybeSingle();
      if (error) throw error;
      previousAlert = data;
    }
    const deliveryFromStatus = (status: string | null | undefined) => {
      if (status === "sent") return "already_sent";
      if (status === "failed") return "failed";
      if (status === "not_linked") return "not_linked";
      if (status === "superseded") return "superseded";
      if (status === "pending" || status === "sending") return "already_processing";
      return "already_processed_or_in_progress";
    };

    const [
      { data: owner, error: ownerError },
      { data: buyer, error: buyerError },
      { data: supplier, error: supplierError },
    ] = await Promise.all([
      admin.from("profiles").select("telegram_chat_id").eq("role", "owner").maybeSingle(),
      admin.from("profiles").select("display_name,telegram_username,telegram_id,telegram_chat_id").eq("id", order.customer_id).single(),
      admin.from("suppliers").select("name").eq("id", order.supplier_id).single(),
    ]);
    if (ownerError) throw ownerError;
    if (buyerError) throw buyerError;
    if (supplierError) throw supplierError;

    let promoCode = "";
    if (order.promo_code_id) {
      const { data: promo, error: promoError } = await admin.from("promo_codes")
        .select("code").eq("id", order.promo_code_id).maybeSingle();
      if (promoError) throw promoError;
      promoCode = promo?.code ?? "";
    }

    const original = Number(order.original_amount_kopecks ?? order.amount_kopecks);
    const discount = Number(order.discount_kopecks ?? 0);
    const orderNumber = `ORD-${String(order.public_number).padStart(6, "0")}`;

    let ownerDelivery = ownerClaimed
      ? "pending"
      : deliveryFromStatus(previousAlert?.telegram_delivery_status);
    if (ownerClaimed) {
      if (!owner?.telegram_chat_id) {
        const { error } = await admin.from("owner_order_alerts").update({
          telegram_delivery_status: "not_linked",
          telegram_error: "Владелец ещё не подключил Telegram-бота командой /start.",
        }).eq("order_id", orderId);
        if (error) throw error;
        ownerDelivery = "not_linked";
      } else if (!botToken) {
        const { error } = await admin.from("owner_order_alerts").update({
          telegram_delivery_status: "failed",
          telegram_error: "Не удалось отправить уведомление.",
        }).eq("order_id", orderId);
        if (error) throw error;
        ownerDelivery = "failed";
      } else {
        const buyerName = buyer.display_name || (buyer.telegram_id ? `Telegram ${buyer.telegram_id}` : "Покупатель");
        const username = buyer.telegram_username ? `@${buyer.telegram_username.replace(/^@/, "")}` : "не указан";
        const ownerLines = [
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
        try {
          await sendTelegram(botToken, Number(owner.telegram_chat_id), ownerLines.join("\n"));
          const { error } = await admin.from("owner_order_alerts").update({
            telegram_delivery_status: "sent", telegram_error: null, sent_at: new Date().toISOString(),
          }).eq("order_id", orderId);
          if (error) throw error;
          ownerDelivery = "sent";
          ownerClaimed = false;
        } catch {
          await admin.from("owner_order_alerts").update({
            telegram_delivery_status: "failed",
            telegram_error: "Не удалось отправить уведомление.",
          }).eq("order_id", orderId);
          ownerDelivery = "failed";
          ownerClaimed = false;
          console.error("notify-owner-new-order: owner delivery failed.");
        }
      }
      ownerClaimed = false;
    }

    let buyerDelivery = buyerClaimed
      ? "pending"
      : deliveryFromStatus(previousAlert?.buyer_telegram_delivery_status);
    if (buyerClaimed) {
      if (!buyer.telegram_chat_id) {
        const { error } = await admin.from("owner_order_alerts").update({
          buyer_telegram_delivery_status: "not_linked",
          buyer_telegram_error: "Покупатель ещё не подключил Telegram-бота командой /start.",
        }).eq("order_id", orderId);
        if (error) throw error;
        buyerDelivery = "not_linked";
      } else if (!botToken) {
        const { error } = await admin.from("owner_order_alerts").update({
          buyer_telegram_delivery_status: "failed",
          buyer_telegram_error: "Не удалось отправить уведомление.",
        }).eq("order_id", orderId);
        if (error) throw error;
        buyerDelivery = "failed";
      } else {
        const buyerLines = [
          "Изменение статуса заказа",
          "",
          `Заказ ${orderNumber} на ${order.gigabytes} ГБ — принят.`,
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
          const { error } = await admin.from("owner_order_alerts").update({
            buyer_telegram_delivery_status: "sent",
            buyer_telegram_error: null,
          }).eq("order_id", orderId);
          if (error) throw error;
          buyerDelivery = "sent";
          buyerClaimed = false;
        } catch {
          await admin.from("owner_order_alerts").update({
            buyer_telegram_delivery_status: "failed",
            buyer_telegram_error: "Не удалось отправить уведомление.",
          }).eq("order_id", orderId);
          buyerDelivery = "failed";
          buyerClaimed = false;
          console.error("notify-owner-new-order: buyer delivery failed.");
        }
      }
      buyerClaimed = false;
    }

    return json({ ok: true, owner_delivery: ownerDelivery, buyer_delivery: buyerDelivery });
  } catch {
    if (ownerClaimed && orderId) {
      await admin.from("owner_order_alerts").update({
        telegram_delivery_status: "failed",
        telegram_error: "Не удалось отправить уведомление.",
      }).eq("order_id", orderId);
    }
    if (buyerClaimed && orderId) {
      await admin.from("owner_order_alerts").update({
        buyer_telegram_delivery_status: "failed",
        buyer_telegram_error: "Не удалось отправить уведомление.",
      }).eq("order_id", orderId);
    }
    console.error("notify-owner-new-order: internal error");
    return json({ error: "Не удалось отправить уведомление. Попробуйте позже." }, 500);
  }
});
