import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function telegram(token: string, method: string, body: unknown) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.description || "Telegram API error");
  return result;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok");
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const expected = Deno.env.get("TELEGRAM_WEBHOOK_SECRET") || "";
  const supplied = req.headers.get("x-telegram-bot-api-secret-token") || "";
  if (!expected || !safeEqual(expected, supplied)) return json({ error: "Unauthorized" }, 401);

  const token = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!token || !url || !serviceKey) return json({ error: "Server is not configured" }, 503);

  let admin: ReturnType<typeof createClient> | null = null;
  let updateId: number | null = null;
  try {
    const update = await req.json();
    updateId = Number.isSafeInteger(update?.update_id) && update.update_id >= 0 ? update.update_id : null;
    admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

    // Telegram may redeliver the same update. Claim its ID before running the command.
    if (updateId !== null) {
      const { error: dedupeError } = await admin.from("telegram_webhook_updates")
        .insert({ update_id: updateId });
      if (dedupeError?.code === "23505") return json({ ok: true, duplicate: true });
      if (dedupeError) throw dedupeError;
      const { error: cleanupError } = await admin.from("telegram_webhook_updates")
        .delete().lt("received_at", new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString());
      if (cleanupError) console.error("telegram webhook dedupe cleanup:", cleanupError);
    }

    const message = update?.message;
    if (!message?.from?.id || !message?.chat?.id || message.chat.type !== "private" || typeof message.text !== "string") {
      return json({ ok: true });
    }
    const command = message.text.trim().split(/\s+/, 1)[0].split("@")[0];
    const telegramId = Number(message.from.id);
    const chatId = Number(message.chat.id);
    if (!Number.isSafeInteger(telegramId) || !Number.isSafeInteger(chatId)) return json({ ok: true });

    const { data: profile, error } = await admin.from("profiles")
      .select("id,telegram_id").eq("telegram_id", telegramId).maybeSingle();
    if (error) throw error;

    if (command === "/start") {
      if (!profile) {
        await telegram(token, "sendMessage", {
          chat_id: chatId,
          text: "Сначала откройте мини-приложение T2 Giga через Telegram и войдите в свой аккаунт. Затем вернитесь сюда и нажмите /start.",
        });
        return json({ ok: true });
      }
      const { error: updateError } = await admin.from("profiles").update({
        telegram_chat_id: chatId, telegram_linked_at: new Date().toISOString(),
      }).eq("id", profile.id);
      if (updateError) throw updateError;
      await telegram(token, "sendMessage", {
        chat_id: chatId,
        text: "Готово! Этот чат привязан к вашему профилю T2 Giga.\n\nЗдесь будут приходить уведомления об изменениях статуса заказов.\n\n/help — список команд",
      });
    } else if (command === "/stop") {
      if (!profile) {
        await telegram(token, "sendMessage", {
          chat_id: chatId,
          text: "Профиль T2 Giga не найден. Уведомления уже отключены.",
        });
        return json({ ok: true });
      }
      const { error: updateError } = await admin.from("profiles").update({
        telegram_chat_id: null, telegram_linked_at: null,
      }).eq("id", profile.id);
      if (updateError) throw updateError;
      await telegram(token, "sendMessage", {
        chat_id: chatId,
        text: "Уведомления T2 Giga отключены. Чтобы включить их снова, отправьте /start.",
      });
    } else if (command === "/help") {
      await telegram(token, "sendMessage", {
        chat_id: chatId,
        text: "Команды бота T2 Giga:\n\n/start — подключить уведомления\n/stop — отключить уведомления\n/help — показать список команд",
      });
    }
    return json({ ok: true });
  } catch (error) {
    // Release the update claim on a handled failure so Telegram's redelivery can retry it.
    if (admin && updateId !== null) {
      const { error: releaseError } = await admin.from("telegram_webhook_updates")
        .delete().eq("update_id", updateId);
      if (releaseError) console.error("telegram webhook dedupe release:", releaseError);
    }
    console.error("telegram-webhook: internal error");
    return json({ error: "Webhook processing failed" }, 500);
  }
});
