/**
 * 2-account Telegram auto-reply (GramJS)
 * ✅ faqat private
 * ✅ kim nima yozsa ham 🔥 reaction
 * ✅ text ichida keyword bo‘lsa javob beradi
 * ✅ sticker yuborsa — o‘sha stickerni qaytaradi
 * ✅ gif yuborsa — o‘sha gifni qaytaradi
 *
 * ✅ LIMIT faqat belgilangan userId’lar uchun (sticker+gif birga):
 *    - 30 sekund ichida max 2 ta
 *    - 1 kunda max 6 ta
 * ❗ qolgan userlarda LIMIT YO‘Q (cheksiz)
 *
 * .env:
 * API_ID=...
 * API_HASH=...
 * SESSION_STRING_1=...
 * SESSION_STRING_2=...
 * (ixtiyoriy) LIMITED_USER_IDS=8215452814,123456789,987654321
 */

require("dotenv").config();

const { TelegramClient, Api } = require("telegram");
const { StringSession } = require("telegram/sessions");
const { NewMessage } = require("telegram/events");

const apiId = Number(process.env.API_ID);
const apiHash = process.env.API_HASH;

if (!apiId || !apiHash) throw new Error("API_ID yoki API_HASH yo‘q");

/* ================== CONFIG: LIMIT ONLY THESE USERS ================== */
const LIMITED_USER_IDS = new Set(
  String(process.env.LIMITED_USER_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
);

// Agar .env ishlatmasang, shu yerga qo'lda ham yozib qo'yishing mumkin:
// const LIMITED_USER_IDS = new Set(["8215452814", "123456789", "987654321"]);

/* ================== UTIL ================== */
function normalize(text = "") {
  return String(text).toLowerCase().trim();
}

/* ================== AUTO REPLY ================== */
function getAutoReply(text) {
  const t = normalize(text);

  if (t.includes("assalomu alaykum") || t.includes("assalom alaykum")) return "Va alaykum assalom";
  if (t.includes("salom")) return "alik";
  if (t.includes("qalesan")) return "zo'r";
  if (t.includes("nima gap")) return "gap yo'q hozrcha";
  if (t.includes("qayerdasan") || t.includes("qattasan")) return "uydaman yoki o‘qishdaman yoki yo‘ldaman yoki boshqa joydaman";

  return null;
}

/* ================== MEDIA DETECT ================== */
function isStickerMessage(message) {
  if (message?.sticker) return true;
  const doc = message?.media?.document;
  const attrs = doc?.attributes || [];
  return attrs.some((a) => a instanceof Api.DocumentAttributeSticker);
}

function isGifMessage(message) {
  if (message?.gif) return true;

  const doc = message?.media?.document;
  if (!doc) return false;

  const mime = (doc.mimeType || "").toLowerCase();
  const attrs = doc.attributes || [];

  const hasAnimatedAttr = attrs.some((a) => a instanceof Api.DocumentAttributeAnimated);
  const hasVideoAttr = attrs.some((a) => a instanceof Api.DocumentAttributeVideo);

  return hasAnimatedAttr || (mime.startsWith("video/") && hasVideoAttr);
}

/* ================== LIMITER (ONLY FOR LIMITED_USER_IDS) ================== */
/**
 * Key: `${label}:${userId}`
 * - 30s rolling window: max 2 total echoes (sticker+gif)
 * - daily: max 6 total echoes (sticker+gif)
 */
const mediaLimiter = new Map();

function todayKey() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function shouldLimitUser(userId) {
  return LIMITED_USER_IDS.has(String(userId));
}

function canEchoMedia(label, userId) {
  // limit faqat belgilangan userlarda, qolganlarda cheksiz
  if (!userId) return { ok: true, limited: false };
  if (!shouldLimitUser(userId)) return { ok: true, limited: false };

  const key = `${label}:${userId}`;
  const now = Date.now();
  const today = todayKey();

  const state = mediaLimiter.get(key) || {
    windowTs: [],
    day: today,
    dayCount: 0,
  };

  // reset day
  if (state.day !== today) {
    state.day = today;
    state.dayCount = 0;
    state.windowTs = [];
  }

  // cleanup 30s window
  const WINDOW_MS = 30_000;
  state.windowTs = state.windowTs.filter((ts) => now - ts < WINDOW_MS);

  // limits
  if (state.windowTs.length >= 2) {
    mediaLimiter.set(key, state);
    return { ok: false, limited: true, reason: "window_limit" };
  }
  if (state.dayCount >= 6) {
    mediaLimiter.set(key, state);
    return { ok: false, limited: true, reason: "daily_limit" };
  }

  // record
  state.windowTs.push(now);
  state.dayCount += 1;
  mediaLimiter.set(key, state);

  return { ok: true, limited: true };
}

/* ================== 🔥 REACTION ================== */
async function reactFire(client, message) {
  const sender = await message.getSender();
  if (!sender) return;

  const peer = await client.getInputEntity(sender);

  await client.invoke(
    new Api.messages.SendReaction({
      peer,
      msgId: message.id,
      reaction: [new Api.ReactionEmoji({ emoticon: "🔥" })],
      big: false,
      addToRecent: true,
    })
  );
}

/* ================== ECHO MEDIA ================== */
async function echoMedia(client, message) {
  try {
    await message.reply({ file: message.media });
    return true;
  } catch (_) {}

  try {
    await client.sendFile(message.peerId, {
      file: message.media,
      caption: "",
      replyTo: message.id,
    });
    return true;
  } catch (_) {
    return false;
  }
}

/* ================== HANDLER ================== */
function makeHandler(client, label) {
  return async (event) => {
    try {
      const message = event.message;
      const text = message?.message || "";

      if (!message?.isPrivate) return;
      if (message.out) return;
      if (!message.id) return;

      // senderId
      let senderId = null;
      try {
        const sender = await message.getSender();
        senderId = sender?.id?.toString?.() || String(sender?.id || "");
      } catch (_) {}

      // 1) 🔥 reaction
      try {
        await reactFire(client, message);
      } catch (e) {
        console.log(`[${label}] Reaction error:`, e?.message || e);
      }

      // 2) Sticker/GIF echo (limit faqat selected userlarda)
      const sticker = isStickerMessage(message);
      const gif = isGifMessage(message);

      if (sticker || gif) {
        const lim = canEchoMedia(label, senderId);
        if (!lim.ok) return; // limitdan oshsa jim

        const ok = await echoMedia(client, message);
        if (!ok) console.log(`[${label}] Media echo failed (${sticker ? "sticker" : "gif"})`);
        return;
      }

      // 3) Text keyword reply
      const reply = getAutoReply(text);
      if (!reply) return;

      await message.reply({ message: reply });
    } catch (e) {
      console.log(`[${label}] Handler error:`, e?.message || e);
    }
  };
}

/* ================== START CLIENT ================== */
async function startClient(sessionString, label) {
  const client = new TelegramClient(new StringSession(sessionString), apiId, apiHash, {
    connectionRetries: 5,
  });

  await client.connect();

  try {
    await client.getDialogs({ limit: 200 });
  } catch (_) {}

  client.addEventHandler(makeHandler(client, label), new NewMessage({}));

  console.log(`✅ ${label} ishga tushdi`);
  return client;
}

/* ================== MAIN ================== */
(async () => {
  if (LIMITED_USER_IDS.size) {
    console.log("🔒 LIMIT qo‘yilgan userId’lar:", [...LIMITED_USER_IDS].join(", "));
  } else {
    console.log("ℹ️ LIMITED_USER_IDS bo‘sh: hech kimga limit qo‘yilmagan");
  }

  const tasks = [];

  if (process.env.SESSION_STRING_1) tasks.push(startClient(process.env.SESSION_STRING_1, "ACC1"));
  else console.log("⚠️ SESSION_STRING_1 yo‘q");

  if (process.env.SESSION_STRING_2) tasks.push(startClient(process.env.SESSION_STRING_2, "ACC2"));
  else console.log("⚠️ SESSION_STRING_2 yo‘q");

  if (!tasks.length) throw new Error("Hech qaysi SESSION_STRING berilmagan");

  await Promise.all(tasks);

  console.log("\n🤖 BOT TAYYOR:");
  console.log("• 2 ta account");
  console.log("• shaxsiyda hamma xabarga 🔥");
  console.log("• sticker/gif yuborsa — o‘sha media qaytadi");
  console.log("• LIMIT faqat LIMITED_USER_IDS dagilarga: 30s=2ta, 1kun=6ta");
  console.log("• text ichida keyword bo‘lsa ham javob beradi\n");
})();
