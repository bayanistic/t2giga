import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

async function sendTelegram(token: string, chatId: number, message: string) {
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: message, disable_web_page_preview: true }),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.description || "Telegram API error");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
    const authorization = req.headers.get("Authorization");
    if (!url || !anonKey || !serviceKey || !botToken || !authorization) {
      return json({ error: "Сервер рассылки не настроен или отсутствует авторизация." }, 503);
    }

    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
    const { data: authData, error: authError } = await userClient.auth.getUser();
    if (authError || !authData.user) return json({ error: "Не удалось проверить пользователя." }, 401);

    const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: owner, error: ownerError } = await admin.from("profiles")
      .select("id,role,telegram_chat_id").eq("id", authData.user.id).maybeSingle();
    if (ownerError) throw ownerError;
    if (!owner || owner.role !== "owner") return json({ error: "Доступ только владельцу." }, 403);

    const body = await req.json();
    const action = body?.action;
    const message = typeof body?.message === "string" ? body.message.trim() : "";
    if (!["preview", "test", "send"].includes(action)) return json({ error: "Неизвестное действие." }, 400);
    if (!message || message.length > 4096) return json({ error: "Текст должен содержать от 1 до 4096 символов." }, 400);

    if (action === "preview") {
      const { count, error } = await admin.from("profiles").select("id", { count: "exact", head: true })
        .eq("role", "customer").not("telegram_chat_id", "is", null);
      if (error) throw error;
      return json({ ok: true, recipients: count ?? 0 });
    }

    if (action === "test") {
      if (!owner.telegram_chat_id) return json({ error: "Сначала подключите Telegram владельца командой /start." }, 400);
      await sendTelegram(botToken, Number(owner.telegram_chat_id), "🧪 Тестовая рассылка T2 Giga\n\n" + message);
      return json({ ok: true, delivery: "sent" });
    }

    const requestId = body?.requestId;
    if (typeof requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(requestId)) {
      return json({ error: "Некорректный идентификатор рассылки." }, 400);
    }
    const { data: campaign, error: campaignError } = await admin.from("telegram_broadcasts")
      .insert({ request_id: requestId, owner_id: owner.id, message, status: "sending" })
      .select("id").single();
    if (campaignError) {
      if (campaignError.code === "23505") return json({ error: "Эта рассылка уже запускалась. Повторно она не отправлялась.", duplicate: true }, 409);
      throw campaignError;
    }

    let sent = 0;
    let failed = 0;
    let total = 0;
    const pageSize = 100;
    for (let offset = 0; ; offset += pageSize) {
      const { data: recipients, error: recipientsError } = await admin.from("profiles")
        .select("id,telegram_chat_id").eq("role", "customer").not("telegram_chat_id", "is", null)
        .order("created_at", { ascending: true }).range(offset, offset + pageSize - 1);
      if (recipientsError) throw recipientsError;
      if (!recipients?.length) break;
      total += recipients.length;
      for (const recipient of recipients) {
        const { data: delivery, error: insertError } = await admin.from("telegram_broadcast_deliveries")
          .insert({ broadcast_id: campaign.id, profile_id: recipient.id, chat_id: recipient.telegram_chat_id, status: "pending" })
          .select("id").single();
        if (insertError) {
          if (insertError.code === "23505") continue;
          throw insertError;
        }
        try {
          await sendTelegram(botToken, Number(recipient.telegram_chat_id), message);
          await admin.from("telegram_broadcast_deliveries")
            .update({ status: "sent", sent_at: new Date().toISOString(), error: null }).eq("id", delivery.id);
          sent++;
        } catch (error) {
          const reason = error instanceof Error ? error.message.slice(0, 500) : "Telegram API error";
          await admin.from("telegram_broadcast_deliveries")
            .update({ status: "failed", error: reason }).eq("id", delivery.id);
          failed++;
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
    }

    const status = failed === 0 ? "completed" : sent === 0 ? "failed" : "completed_with_errors";
    await admin.from("telegram_broadcasts").update({
      status, total_recipients: total, sent_count: sent, failed_count: failed,
      completed_at: new Date().toISOString(),
    }).eq("id", campaign.id);
    return json({ ok: true, total, sent, failed, campaignId: campaign.id });
  } catch (error) {
    console.error("telegram-broadcast:", error);
    return json({ error: error instanceof Error ? error.message : "Ошибка рассылки." }, 500);
  }
});
