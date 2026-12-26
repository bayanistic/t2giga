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
  let alertClaimed = false;
  let alertReviewId: string | null = null;
  let admin: ReturnType<typeof createClient> | null = null;
  try {
    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Не удалось проверить пользователя." }, 401);
    const body = await req.json();
    const reviewId = body?.reviewId;
    alertReviewId = typeof reviewId === "string" ? reviewId : null;
    if (typeof reviewId !== "string" || !/^[0-9a-f-]{36}$/i.test(reviewId)) return json({ error: "Некорректный отзыв." }, 400);
    admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: callerProfile, error: callerProfileError } = await admin.from("profiles").select("role").eq("id", userData.user.id).maybeSingle();
    if (callerProfileError) throw callerProfileError;
    const isOwner = callerProfile?.role === "owner";
    const { data: review, error: reviewError } = await admin.from("reviews").select("id,customer_id,order_id,rating,body,author_name,is_anonymous,supplier_id,is_published").eq("id", reviewId).maybeSingle();
    if (reviewError) throw reviewError;
    if (!review || (review.customer_id !== userData.user.id && !isOwner)) return json({ error: "Отзыв не найден или доступ запрещён." }, 404);
    if (review.is_published) return json({ ok: true, delivery: "already_processed" });
    const { data: order, error: orderError } = await admin.from("orders")
      .select("public_number,gigabytes").eq("id", review.order_id).single();
    if (orderError) throw orderError;
    const { data: claimed, error: claimError } = await admin.rpc("claim_owner_review_alert", { p_review_id: reviewId });
    if (claimError) throw claimError;
    if (!claimed) {
      const { data: existingAlert, error: existingAlertError } = await admin.from("owner_review_alerts")
        .select("telegram_delivery_status").eq("review_id", reviewId).maybeSingle();
      if (existingAlertError) throw existingAlertError;
      const status = existingAlert?.telegram_delivery_status;
      if (status === "sent") return json({ ok: true, delivery: "already_processed" });
      if (status === "pending" || status === "sending") return json({ ok: true, delivery: "already_processing" });
      return json({ ok: true, delivery: status || "already_processed" });
    }
    alertClaimed = true;
    const [{ data: owner, error: ownerError }, { data: supplier, error: supplierError }] = await Promise.all([
      admin.from("profiles").select("telegram_chat_id").eq("role", "owner").maybeSingle(),
      admin.from("suppliers").select("name").eq("id", review.supplier_id).single(),
    ]);
    if (ownerError) throw ownerError;
    if (supplierError) throw supplierError;
    if (!owner?.telegram_chat_id) {
      const { error: notLinkedError } = await admin.from("owner_review_alerts").update({
        telegram_delivery_status: "not_linked",
        telegram_error: "Владелец ещё не подключил Telegram-бота командой /start.",
      }).eq("review_id", reviewId);
      if (notLinkedError) throw notLinkedError;
      alertClaimed = false;
      return json({ ok: true, delivery: "not_linked" });
    }
    if (!botToken) throw new Error("TELEGRAM_BOT_TOKEN is not configured.");
    const author = review.is_anonymous ? "Анонимный покупатель" : (review.author_name || "Покупатель");
    const message = [
      "Изменение статуса отзыва",
      "",
      "Заказ ORD-" + String(order.public_number).padStart(6, "0") + " на " + order.gigabytes + " ГБ — отзыв отправлен на модерацию.",
      "",
      "Новый отзыв.",
      "Поставщик: " + supplier.name,
      "Оценка: " + review.rating + "/5",
      "Автор: " + author,
      "Текст: " + review.body,
      "Статус: ожидает проверки владельцем.",
    ].join("\n");
    await sendTelegram(botToken, Number(owner.telegram_chat_id), message);
    const { error: sentUpdateError } = await admin.from("owner_review_alerts").update({
      telegram_delivery_status: "sent", telegram_error: null, sent_at: new Date().toISOString(),
    }).eq("review_id", reviewId);
    if (sentUpdateError) throw sentUpdateError;
    alertClaimed = false;
    return json({ ok: true, delivery: "sent" });
  } catch (error) {
    if (alertClaimed && alertReviewId && admin) {
      const { error: failedUpdateError } = await admin.from("owner_review_alerts").update({
        telegram_delivery_status: "failed",
        telegram_error: "Не удалось отправить уведомление.",
      }).eq("review_id", alertReviewId);
      if (failedUpdateError) console.error("Internal diagnostic update failed.");
    }
    console.error("notify-owner-new-review: internal error");
    return json({ error: "Не удалось выполнить операцию. Попробуйте позже." }, 500);
  }
});
