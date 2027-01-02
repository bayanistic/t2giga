import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function hex(bytes: ArrayBuffer) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmac(keyBytes: Uint8Array<ArrayBuffer>, message: string) {
  const key = await crypto.subtle.importKey(
    "raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function validateInitData(initData: string, botToken: string) {
  const params = new URLSearchParams(initData);
  const receivedHash = params.get("hash");
  const authDate = Number(params.get("auth_date"));
  const userRaw = params.get("user");
  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash) || !Number.isFinite(authDate) || !userRaw) {
    throw new Error("Некорректные данные Telegram.");
  }

  const now = Math.floor(Date.now() / 1000);
  if (authDate > now + 30 || now - authDate > 600) {
    throw new Error("Сессия Telegram устарела. Откройте приложение заново.");
  }

  // Telegram WebApp HMAC validation: exclude only "hash".
  // "signature", when present, remains part of the data-check string.
  const dataCheckString = [...params.entries()]
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  // secret_key = HMAC_SHA256(key="WebAppData", message=bot_token)
  const secretKey = await hmac(new TextEncoder().encode("WebAppData"), botToken);
  // calculated_hash = HMAC_SHA256(key=secret_key, message=data_check_string)
  const calculatedHash = hex(await crypto.subtle.sign(
    "HMAC",
    await crypto.subtle.importKey("raw", secretKey, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]),
    new TextEncoder().encode(dataCheckString),
  ));

  if (!safeEqual(calculatedHash, receivedHash.toLowerCase())) {
    throw new Error("Подпись Telegram не прошла проверку.");
  }

  const user = JSON.parse(userRaw);
  if (!Number.isSafeInteger(user.id) || user.id <= 0) throw new Error("Не удалось определить Telegram ID.");
  return user as { id: number; first_name?: string; last_name?: string; username?: string };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
    const ownerTelegramId = Deno.env.get("OWNER_TELEGRAM_ID");
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!botToken || !ownerTelegramId || !supabaseUrl || !serviceRoleKey) {
    console.error("telegram-auth: internal error");
      return json({ error: "Сервер авторизации ещё не настроен." }, 503);
    }

    let body: { initData?: unknown };
    try {
      body = await req.json();
    } catch {
      return json({ error: "Некорректный формат запроса." }, 400);
    }
    if (typeof body.initData !== "string" || body.initData.length > 10_000) {
      return json({ error: "Не переданы данные Telegram." }, 400);
    }

    const tgUser = await validateInitData(body.initData, botToken);
    const telegramId = String(tgUser.id);
    const email = `tg-${telegramId}@telegram.t2giga.invalid`;
    const displayName = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(" ") || tgUser.username || `Telegram ${telegramId}`;
    const role = telegramId === ownerTelegramId ? "owner" : "customer";

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: existing, error: lookupError } = await admin
      .from("profiles").select("id").eq("telegram_id", telegramId).maybeSingle();
    if (lookupError) throw lookupError;

    let userId = existing?.id as string | undefined;
    if (!userId) {
      const { data: created, error: createError } = await admin.auth.admin.createUser({
        email,
        email_confirm: true,
        password: crypto.randomUUID(),
        user_metadata: { telegram_id: telegramId },
      });
      if (createError) throw createError;
      userId = created.user.id;
    }

    const { error: profileError } = await admin.from("profiles").upsert({
      id: userId,
      telegram_id: telegramId,
      display_name: displayName,
      telegram_username: tgUser.username ? tgUser.username.replace(/^@/, "") : null,
      role,
      updated_at: new Date().toISOString(),
    }, { onConflict: "id" });
    if (profileError) throw profileError;

    const { data: link, error: linkError } = await admin.auth.admin.generateLink({
      type: "magiclink",
      email,
    });
    if (linkError) throw linkError;
    const tokenHash = link.properties?.hashed_token;
    if (!tokenHash) throw new Error("Не удалось создать пользовательскую сессию.");

    return json({
      token_hash: tokenHash,
      role,
      display_name: displayName,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Ошибка авторизации.";
    console.error("telegram-auth: internal error");
    if (/Сессия Telegram устарела|Подпись Telegram не прошла проверку/i.test(message)) {
      return json({ error: message }, 401);
    }
    if (/Некорректные данные Telegram|Не удалось определить Telegram ID|Unexpected end of JSON/i.test(message)) {
      return json({ error: message }, 400);
    }
    return json({ error: "Внутренняя ошибка авторизации. Попробуйте ещё раз позже." }, 500);
  }
});
