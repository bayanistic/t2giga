import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

async function sendTelegram(token: string, chatId: number, message: string, image?: Blob | null) {
  const hasHtml = /<\\/?(?:b|strong|i|em|u|ins|s|strike|del|code|pre|a)\\b|&(?:amp|lt|gt|quot|#\\d+);/i.test(message);
  let response: Response;
  if (image) {
    const form = new FormData(); form.append("chat_id", String(chatId)); form.append("photo", image, "broadcast-image");
    if (message) form.append("caption", message);
    if (message && hasHtml) form.append("parse_mode", "HTML");
    response = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, { method: "POST", body: form });
  } else {
    response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: message, ...(hasHtml ? { parse_mode: "HTML" } : {}), disable_web_page_preview: true }),
    });
  }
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

    if (action === "history") {
      const { data, error } = await admin.from("telegram_broadcasts")
        .select("id,message,status,total_recipients,sent_count,failed_count,created_at,completed_at")
        .eq("owner_id", owner.id).order("created_at", { ascending: false }).limit(15);
      if (error) throw error;
      return json({ ok: true, campaigns: data ?? [] });
    }

    if (action === "preview") {
      const { count, error } = await admin.from("profiles").select("id", { count: "exact", head: true })
        .eq("role", "customer").not("telegram_chat_id", "is", null);
      if (error) throw error;
      return json({ ok: true, recipients: count ?? 0 });
    }

    const message = typeof body?.message === "string" ? body.message.trim() : "";
    const imagePath = typeof body?.imagePath === "string" ? body.imagePath : null;
    if (imagePath && !new RegExp(`^${owner.id}/[0-9a-f-]{36}\\.(?:jpg|png|webp)$`, "i").test(imagePath)) return json({ error: "Некорректное изображение рассылки." }, 400);
    const plainMessageLength = message.replace(/<[^>]*>/g, "").replace(/&(?:amp|lt|gt|quot|#\\d+);/gi, "x").length;
    const messageLimit = imagePath ? 1024 : 4096;
    const validMessage = (message.length > 0 || Boolean(imagePath)) && message.length <= 8192 && plainMessageLength <= messageLimit;
    let campaignMessage = message;
    let campaignImagePath: string | null = imagePath;
    if (action === "test") {
      if (!validMessage) return json({ error: imagePath ? "Подпись к фото должна быть не длиннее 1024 символов." : "Текст сообщения должен содержать от 1 до 4096 символов." }, 400);
      if (!owner.telegram_chat_id) return json({ error: "Сначала подключите Telegram владельца командой /start." }, 400);
      let image: Blob | null = null;
      try {
        if (imagePath) {
          const { data, error } = await admin.storage.from("broadcast-media").download(imagePath);
          if (error || !data) throw error || new Error("Image unavailable");
          image = data;
        }
        await sendTelegram(botToken, Number(owner.telegram_chat_id), image ? message : "🧪 Тестовая рассылка T2 Giga\\n\\n" + message, image);
        return json({ ok: true, delivery: "sent" });
      } finally {
        if (imagePath) await admin.storage.from("broadcast-media").remove([imagePath]);
      }
    }

    if (action === "send") {
      if (!validMessage) return json({ error: imagePath ? "Подпись к фото должна быть не длиннее 1024 символов." : "Текст сообщения должен содержать от 1 до 4096 символов." }, 400);
      const requestId = body?.requestId;
      if (typeof requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(requestId)) {
        return json({ error: "Некорректный идентификатор рассылки." }, 400);
      }
      const { data: campaign, error: campaignError } = await admin.from("telegram_broadcasts")
        .insert({ request_id: requestId, owner_id: owner.id, message: JSON.stringify({ version: 2, text: message, imagePath }), status: "sending" })
        .select("id").single();
      if (campaignError) {
        if (campaignError.code === "23505") return json({ error: "Эта рассылка уже запускалась. Найдите её в истории и продолжите.", duplicate: true }, 409);
        throw campaignError;
      }
      campaignId = campaign.id;
      const { error: snapshotError } = await admin.rpc("snapshot_telegram_broadcast_recipients", { p_broadcast_id: campaignId });
      if (snapshotError) throw snapshotError;
    } else if (action === "resume") {
      const id = body?.campaignId;
      if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Некорректный идентификатор рассылки." }, 400);
      campaignId = id;
      const { data: campaign, error } = await admin.from("telegram_broadcasts")
        .select("id,owner_id,status,message").eq("id", campaignId).maybeSingle();
      if (error) throw error;
      if (!campaign || campaign.owner_id !== owner.id) return json({ error: "Рассылка не найдена." }, 404);
      const savedContent = (() => { try { const parsed = JSON.parse(campaign.message); return parsed?.version === 2 ? parsed : null; } catch { return null; } })();
      campaignMessage = savedContent?.text ?? campaign.message;
      campaignImagePath = typeof savedContent?.imagePath === "string" ? savedContent.imagePath : null;
      if (campaignImagePath && !new RegExp(`^${owner.id}/[0-9a-f-]{36}\\.(?:jpg|png|webp)import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

async function sendTelegram(token: string, chatId: number, message: string, image?: Blob | null) {
  const hasHtml = /<\\/?(?:b|strong|i|em|u|ins|s|strike|del|code|pre|a)\\b|&(?:amp|lt|gt|quot|#\\d+);/i.test(message);
  let response: Response;
  if (image) {
    const form = new FormData(); form.append("chat_id", String(chatId)); form.append("photo", image, "broadcast-image");
    if (message) form.append("caption", message);
    if (message && hasHtml) form.append("parse_mode", "HTML");
    response = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, { method: "POST", body: form });
  } else {
    response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: message, ...(hasHtml ? { parse_mode: "HTML" } : {}), disable_web_page_preview: true }),
    });
  }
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

    if (action === "history") {
      const { data, error } = await admin.from("telegram_broadcasts")
        .select("id,message,status,total_recipients,sent_count,failed_count,created_at,completed_at")
        .eq("owner_id", owner.id).order("created_at", { ascending: false }).limit(15);
      if (error) throw error;
      return json({ ok: true, campaigns: data ?? [] });
    }

    if (action === "preview") {
      const { count, error } = await admin.from("profiles").select("id", { count: "exact", head: true })
        .eq("role", "customer").not("telegram_chat_id", "is", null);
      if (error) throw error;
      return json({ ok: true, recipients: count ?? 0 });
    }

    const message = typeof body?.message === "string" ? body.message.trim() : "";
    const imagePath = typeof body?.imagePath === "string" ? body.imagePath : null;
    if (imagePath && !new RegExp(`^${owner.id}/[0-9a-f-]{36}\\.(?:jpg|png|webp)$`, "i").test(imagePath)) return json({ error: "Некорректное изображение рассылки." }, 400);
    const plainMessageLength = message.replace(/<[^>]*>/g, "").replace(/&(?:amp|lt|gt|quot|#\\d+);/gi, "x").length;
    const messageLimit = imagePath ? 1024 : 4096;
    const validMessage = (message.length > 0 || Boolean(imagePath)) && message.length <= 8192 && plainMessageLength <= messageLimit;
    let campaignMessage = message;
    let campaignImagePath: string | null = imagePath;
    if (action === "test") {
      if (!validMessage) return json({ error: imagePath ? "Подпись к фото должна быть не длиннее 1024 символов." : "Текст сообщения должен содержать от 1 до 4096 символов." }, 400);
      if (!owner.telegram_chat_id) return json({ error: "Сначала подключите Telegram владельца командой /start." }, 400);
      let image: Blob | null = null;
      try {
        if (imagePath) {
          const { data, error } = await admin.storage.from("broadcast-media").download(imagePath);
          if (error || !data) throw error || new Error("Image unavailable");
          image = data;
        }
        await sendTelegram(botToken, Number(owner.telegram_chat_id), image ? message : "🧪 Тестовая рассылка T2 Giga\\n\\n" + message, image);
        return json({ ok: true, delivery: "sent" });
      } finally {
        if (imagePath) await admin.storage.from("broadcast-media").remove([imagePath]);
      }
    }

    if (action === "send") {
      if (!validMessage) return json({ error: imagePath ? "Подпись к фото должна быть не длиннее 1024 символов." : "Текст сообщения должен содержать от 1 до 4096 символов." }, 400);
      const requestId = body?.requestId;
      if (typeof requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(requestId)) {
        return json({ error: "Некорректный идентификатор рассылки." }, 400);
      }
      const { data: campaign, error: campaignError } = await admin.from("telegram_broadcasts")
        .insert({ request_id: requestId, owner_id: owner.id, message: JSON.stringify({ version: 2, text: message, imagePath }), status: "sending" })
        .select("id").single();
      if (campaignError) {
        if (campaignError.code === "23505") return json({ error: "Эта рассылка уже запускалась. Найдите её в истории и продолжите.", duplicate: true }, 409);
        throw campaignError;
      }
      campaignId = campaign.id;
      const { error: snapshotError } = await admin.rpc("snapshot_telegram_broadcast_recipients", { p_broadcast_id: campaignId });
      if (snapshotError) throw snapshotError;
    } else if (action === "resume") {
      const id = body?.campaignId;
      if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Некорректный идентификатор рассылки." }, 400);
      campaignId = id;
      const { data: campaign, error } = await admin.from("telegram_broadcasts")
        .select("id,owner_id,status,message").eq("id", campaignId).maybeSingle();
      if (error) throw error;
      if (!campaign || campaign.owner_id !== owner.id) return json({ error: "Рассылка не найдена." }, 404);
, "i").test(campaignImagePath)) throw new Error("Invalid stored broadcast image");
      if (["completed", "completed_with_errors"].includes(campaign.status)) {
        return json({ error: "Эта рассылка уже завершена.", completed: true }, 409);
      }
      if (campaign.status === "failed") {
        const { error: reopenError } = await admin.from("telegram_broadcasts")
          .update({ status: "sending", completed_at: null }).eq("id", campaignId).eq("status", "failed");
        if (reopenError) throw reopenError;
      }
    } else {
      return json({ error: "Неизвестное действие." }, 400);
    }

    let campaignImage: Blob | null = null;
    if (campaignImagePath) {
      const { data, error } = await admin.storage.from("broadcast-media").download(campaignImagePath);
      if (error || !data) throw error || new Error("Broadcast image unavailable");
      campaignImage = data;
    }

    const { data: claimed, error: claimError } = await admin.rpc("claim_telegram_broadcast_deliveries", {
      p_broadcast_id: campaignId, p_limit: 40,
    });
    if (claimError) throw claimError;

    for (const recipient of claimed ?? []) {
      try {
        await sendTelegram(botToken, Number(recipient.recipient_chat_id), campaignMessage, campaignImage);
        const { error } = await admin.from("telegram_broadcast_deliveries").update({
          status: "sent", sent_at: new Date().toISOString(), error: null, claimed_at: null, chat_id: null,
        }).eq("id", recipient.delivery_id).eq("status", "sending");
        if (error) throw error;
      } catch (sendError) {
        const reason = sendError instanceof Error ? sendError.message.slice(0, 500) : "Telegram API error";
        const { error } = await admin.from("telegram_broadcast_deliveries").update({
          status: "failed", error: reason, claimed_at: null,
        }).eq("id", recipient.delivery_id).eq("status", "sending");
        if (error) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    }

    const [
      { count: total, error: totalError },
      { count: sent, error: sentError },
      { count: failed, error: failedError },
      { count: pending, error: pendingError },
      { count: sending, error: sendingError },
    ] = await Promise.all([
      admin.from("telegram_broadcast_deliveries").select("id", { count: "exact", head: true }).eq("broadcast_id", campaignId),
      admin.from("telegram_broadcast_deliveries").select("id", { count: "exact", head: true }).eq("broadcast_id", campaignId).eq("status", "sent"),
      admin.from("telegram_broadcast_deliveries").select("id", { count: "exact", head: true }).eq("broadcast_id", campaignId).eq("status", "failed"),
      admin.from("telegram_broadcast_deliveries").select("id", { count: "exact", head: true }).eq("broadcast_id", campaignId).eq("status", "pending"),
      admin.from("telegram_broadcast_deliveries").select("id", { count: "exact", head: true }).eq("broadcast_id", campaignId).eq("status", "sending"),
    ]);
    if (totalError || sentError || failedError || pendingError || sendingError) throw totalError || sentError || failedError || pendingError || sendingError;

    const sentCount = sent ?? 0;
    const failedCount = failed ?? 0;
    const hasMore = (pending ?? 0) > 0 || (sending ?? 0) > 0;
    const status = hasMore ? "sending" : failedCount === 0 ? "completed" : sentCount === 0 ? "failed" : "completed_with_errors";
    const { error: finishError } = await admin.from("telegram_broadcasts").update({
      status, total_recipients: total ?? 0, sent_count: sentCount, failed_count: failedCount,
      completed_at: hasMore ? null : new Date().toISOString(),
    }).eq("id", campaignId);
    if (finishError) throw finishError;

    return json({
      ok: true, campaignId, total: total ?? 0, sent: sentCount, failed: failedCount,
      pending: pending ?? 0, inProgress: sending ?? 0, hasMore,
      retryAfterSeconds: (sending ?? 0) > 0 && (pending ?? 0) === 0 ? 300 : 0,
    });
  } catch (error) {
    console.error("telegram-broadcast: internal error");
    if (admin && campaignId) {
      const { error: failError } = await admin.from("telegram_broadcasts").update({
        status: "failed", completed_at: new Date().toISOString(),
      }).eq("id", campaignId).eq("status", "sending");
      if (failError) console.error("Internal diagnostic update failed.");
    }
    return json({ error: "Не удалось выполнить рассылку. Проверьте её статус и попробуйте позже." }, 500);
  }
});
