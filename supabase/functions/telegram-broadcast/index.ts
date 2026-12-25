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

  let admin: ReturnType<typeof createClient> | null = null;
  let campaignId: string | null = null;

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

    admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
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
    campaignId = campaign.id;

    const { error: snapshotError } = await admin.rpc("snapshot_telegram_broadcast_recipients", {
      p_broadcast_id: campaignId,
    });
    if (snapshotError) throw snapshotError;

    let lastProfileId: string | null = null;
    while (true) {
      let query = admin.from("telegram_broadcast_deliveries")
        .select("id,profile_id,chat_id")
        .eq("broadcast_id", campaignId)
        .eq("status", "pending")
        .order("profile_id", { ascending: true })
        .limit(100);
      if (lastProfileId) query = query.gt("profile_id", lastProfileId);
      const { data: recipients, error: recipientsError } = await query;
      if (recipientsError) throw recipientsError;
      if (!recipients?.length) break;

      for (const recipient of recipients) {
        lastProfileId = recipient.profile_id;
        try {
          await sendTelegram(botToken, Number(recipient.chat_id), message);
          const { error: updateError } = await admin.from("telegram_broadcast_deliveries")
            .update({ status: "sent", sent_at: new Date().toISOString(), error: null }).eq("id", recipient.id);
          if (updateError) throw updateError;
        } catch (error) {
          const reason = error instanceof Error ? error.message.slice(0, 500) : "Telegram API error";
          const { error: updateError } = await admin.from("telegram_broadcast_deliveries")
            .update({ status: "failed", error: reason }).eq("id", recipient.id);
          if (updateError) throw updateError;
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
    }

    const [
      { count: total, error: totalError },
      { count: sent, error: sentError },
      { count: failed, error: failedError },
    ] = await Promise.all([
      admin.from("telegram_broadcast_deliveries").select("id", { count: "exact", head: true }).eq("broadcast_id", campaignId),
      admin.from("telegram_broadcast_deliveries").select("id", { count: "exact", head: true }).eq("broadcast_id", campaignId).eq("status", "sent"),
      admin.from("telegram_broadcast_deliveries").select("id", { count: "exact", head: true }).eq("broadcast_id", campaignId).eq("status", "failed"),
    ]);
    if (totalError) throw totalError;
    if (sentError) throw sentError;
    if (failedError) throw failedError;

    const sentCount = sent ?? 0;
    const failedCount = failed ?? 0;
    const status = failedCount === 0 ? "completed" : sentCount === 0 ? "failed" : "completed_with_errors";
    const { error: finishError } = await admin.from("telegram_broadcasts").update({
      status, total_recipients: total ?? 0, sent_count: sentCount, failed_count: failedCount,
      completed_at: new Date().toISOString(),
    }).eq("id", campaignId);
    if (finishError) throw finishError;

    return json({ ok: true, total: total ?? 0, sent: sentCount, failed: failedCount, campaignId });
  } catch (error) {
    console.error("telegram-broadcast:", error);
    if (admin && campaignId) {
      const { error: failError } = await admin.from("telegram_broadcasts").update({
        status: "failed",
        completed_at: new Date().toISOString(),
      }).eq("id", campaignId).eq("status", "sending");
      if (failError) console.error("telegram-broadcast campaign failure update:", failError);
    }
    return json({ error: error instanceof Error ? error.message : "Ошибка рассылки." }, 500);
  }
});
