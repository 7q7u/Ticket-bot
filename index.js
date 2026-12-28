const {
  Client,
  GatewayIntentBits,
  Partials,
  ChannelType,
  PermissionFlagsBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  AttachmentBuilder,
  EmbedBuilder
} = require('discord.js');
const express = require('express');
const fs = require('fs');
const path = require('path');

const DEFAULT_STAFF_CHANNEL_ID = '1586054550601732290';
const DEFAULT_STAFF_ROLE_ID = '1586054395408154727';
const DEFAULT_PARTNER_REVIEW_CHANNEL_ID = '1586054535460421712';
const DEFAULT_PARTNER_PUBLISH_CHANNEL_ID = '1586054591181496534';

const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD;
const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const staffTickets = new Set();
const ticketModes = new Map();       // channelId -> 'support' | 'complaint' | 'partner'
const awaitingCloseMap = new Map();  // channelId -> userId
const pendingPartnerAds = new Map(); // channelId -> last link/ad text sent before saying "بارتنر"

const configPath = path.join(__dirname, 'config.json');
const dailyQueuePath = path.join(__dirname, 'daily_queue.json');

let availableModelsCache = [];
let exhaustedModels = new Set();
let lastReportDate = '';

const ticketWaitTimers = new Map();
const ticketNotifiedSet = new Set();
const pendingPartners = new Map(); // reviewMessageId -> { ticketChannelId, userId, userTag, serverName, adText, timer, resolved }

const DEFAULT_PARTNER_TEXT = `**                              [  𝐃𝐨𝐡𝐚  ](https://discord.gg/doh) **        

-# _ _      ⠀ ⠀ . ⠀   fragrant .      diffuse.
  
_ _ ⠀ ⠀⁀➴   luxurious 
.𖥔 ݁ ˖ ✦ ‧₊˚ ⋅      .𖥔 ݁ ˖ ✦‧₊˚‧₊˚ ⋅    .𖥔 ݁  ✦ ‧₊˚ ⋅
                             ⁀➴  elegant 
⠀ִֶָ. ..𓂃 ࣪ ִֶָ🪽་༘࿐..𓂃࿐⠀ִֶָ. ..𓂃 ࣪ ִֶָ🪽་༘𓂃                                                                             
                              visit us  


||@everyone ||`;

const DEFAULT_COMPLAINT_TEMPLATE = `شكوى 

منشن الشخص :

سبب الشكوى : 

هل يوجد دليل ؟ :`;

const DEFAULT_STAFF_APP_TEMPLATE = `نموذج تقديم على الاداره

اسمك : 

عمرك : 

هل سبق دخلت اداره في سيرفر اخر ؟ :

يرجى وضع التاق للقبول النهائي 

وقرائه القوانين والالتزام بها`;

function loadJSON(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}
function saveJSON(filePath, data) {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    console.error(`خطأ في حفظ ${filePath}:`, err.message);
  }
}

function getDefaultConfig() {
  return {
    aiEnabled: true,
    waitAlertEnabled: true,
    waitAlertMinutes: 2,
    staffChannelId: DEFAULT_STAFF_CHANNEL_ID,
    adminRoleId: DEFAULT_STAFF_ROLE_ID,
    partnerReviewChannelId: DEFAULT_PARTNER_REVIEW_CHANNEL_ID,
    partnerPublishChannelId: DEFAULT_PARTNER_PUBLISH_CHANNEL_ID,
    ticketCategoryId: '',
    partnerText: DEFAULT_PARTNER_TEXT,
    complaintTemplate: DEFAULT_COMPLAINT_TEMPLATE,
    staffAppTemplate: DEFAULT_STAFF_APP_TEMPLATE,
    aiSystemPrompt: '',
    autoReplies: {}
  };
}

function loadConfig() {
  const defaults = getDefaultConfig();
  const saved = loadJSON(configPath, {});
  return { ...defaults, ...saved };
}
function saveConfig(newConfig) {
  saveJSON(configPath, newConfig);
}

function loadDailyQueue() {
  return loadJSON(dailyQueuePath, {});
}
function saveDailyQueue(data) {
  saveJSON(dailyQueuePath, data);
}

function recordUserStyle(user, content) {
  if (!content || content.trim().length < 1) return;
  const daily = loadDailyQueue();
  if (!daily[user.id]) {
    daily[user.id] = { tag: user.tag, messages: [] };
  }
  daily[user.id].tag = user.tag;
  daily[user.id].messages.push(content.trim().slice(0, 120));
  daily[user.id].messages = daily[user.id].messages.slice(-10);
  saveDailyQueue(daily);
}

// تحديد نوع التكت من اسمه أو من كلام العضو
function detectTicketMode(channelName, msgLower) {
  const nameLower = (channelName || '').toLowerCase();
  if (
    nameLower.includes('partner') || nameLower.includes('بارتنر') || nameLower.includes('شراك') ||
    msgLower.includes('بارتنر') || msgLower.includes('شراكه') || msgLower.includes('شراكة') || msgLower.includes('partner')
  ) {
    return 'partner';
  }
  if (
    nameLower.includes('report') || nameLower.includes('complaint') || nameLower.includes('شكوى') ||
    msgLower.includes('شكوى') || msgLower.includes('اشتكي') || msgLower.includes('أشتكي') || msgLower.includes('بشتكي')
  ) {
    return 'complaint';
  }
  return 'support';
}

// استخراج اسم السيرفر من رابط ديسكورد أو أي رابط
async function resolveServerName(text, fallbackUsername) {
  const inviteMatch = text.match(/(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord\.com\/invite|discordapp\.com\/invite)\/([a-zA-Z0-9-]+)/i);
  if (inviteMatch) {
    try {
      const res = await fetch(`https://discord.com/api/v10/invites/${inviteMatch[1]}`, {
        signal: AbortSignal.timeout(5000)
      });
      if (res.ok) {
        const data = await res.json();
        if (data.guild?.name) return data.guild.name;
      }
    } catch {}
    return `سيرفر ${fallbackUsername}`;
  }
  const urlMatch = text.match(/https?:\/\/(?:www\.)?([a-zA-Z0-9.-]+)/i);
  if (urlMatch && urlMatch[1]) {
    return urlMatch[1];
  }
  return `سيرفر ${fallbackUsername}`;
}

function hasAnyUrl(text) {
  return /(?:https?:\/\/|discord\.gg\/|discord\.com\/invite\/)/i.test(text);
}

// إرسال طلب البارتنر إلى روم المراجعة (1586054535460421712)
async function submitPartnerForReview(message, adText, config, staffRoleId) {
  const reviewChannelId = config.partnerReviewChannelId || DEFAULT_PARTNER_REVIEW_CHANNEL_ID;
  const reviewChannel = await message.guild.channels.fetch(reviewChannelId).catch(() => null);
  if (!reviewChannel) return false;

  const serverName = await resolveServerName(adText, message.author.username);
  const embed = new EmbedBuilder()
    .setTitle(serverName)
    .setDescription(adText.slice(0, 4000))
    .setFooter({ text: `تذكرة: #${message.channel.name} | بواسطة: ${message.author.tag}` })
    .setColor(0x5865F2);

  const reviewMsg = await reviewChannel.send({
    embeds: [embed],
    allowedMentions: { parse: [] }
  }).catch(() => null);

  if (!reviewMsg) return false;

  await reviewMsg.react('✅').catch(() => {});
  await reviewMsg.react('❌').catch(() => {});

  const waitTimer = setTimeout(async () => {
    const data = pendingPartners.get(reviewMsg.id);
    if (!data || data.resolved) return;
    await reviewChannel.send({
      content: `<@&${staffRoleId}> ⏳ **تذكير:** طلب بارتنر (**${serverName}**) ينتظر القبول أو الرفض.`,
      allowedMentions: { roles: [staffRoleId] }
    }).catch(() => {});
  }, 2 * 60 * 1000);

  pendingPartners.set(reviewMsg.id, {
    ticketChannelId: message.channel.id,
    userId: message.author.id,
    userTag: message.author.tag,
    serverName,
    adText,
    timer: waitTimer,
    resolved: false
  });

  cancelWaitAlert(message.channel.id);
  ticketNotifiedSet.add(message.channel.id);
  return true;
}

// إرسال تنبيهات الصور المحذوفة إلى الخاص (OWNER_ID)
async function dmOwner(content, files = []) {
  const ownerId = process.env.OWNER_ID;
  if (!ownerId) return;
  try {
    const owner = await client.users.fetch(ownerId);
    if (!owner) return;
    await owner.send({
      content: String(content).slice(0, 1950),
      files,
      allowedMentions: { parse: [] }
    });
  } catch (err) {
    console.error('Image Log DM Error:', err.message || err);
  }
}

async function sendLongDM(owner, fullText) {
  const chunks = [];
  let current = '';
  for (const line of fullText.split('\n')) {
    if ((current + '\n' + line).length > 1800) {
      chunks.push(current);
      current = line;
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }
  if (current) chunks.push(current);
  for (const chunk of chunks) {
    await owner.send({ content: chunk, allowedMentions: { parse: [] } });
  }
}

async function sendDailySummaryReport(forceEmptyNote = false) {
  const ownerId = process.env.OWNER_ID;
  if (!ownerId) return;

  const daily = loadDailyQueue();
  const userIds = Object.keys(daily).filter(id => id !== ownerId);

  try {
    const owner = await client.users.fetch(ownerId);
    if (!owner) return;

    if (userIds.length === 0) {
      if (forceEmptyNote) {
        await owner.send('ما فيه أعضاء تفاعلوا اليوم للحين عشان أسوي لك تقرير.');
      }
      return;
    }

    await owner.send(`📊 **التقرير اليومي لأعضاء سيرفر doha** (العدد الكلي: **${userIds.length}** عضو):`);

    const summaryPrompt = `اكتب تحليل مختصر باللهجة القطرية لكل عضو في القائمة (لا تنسَ ولا عضو ولا تقص أي رقم من الآيدي):
لكل عضو اكتب بهالشكل:
👤 **اليوزر:** (الاسم) | **الآيدي:** (الآيدي كامل)
- **جوه وأسلوبه:** (شلون أسلوبه في السيرفر)
- **كيف تتعامل معاه:** (نصيحة مختصرة للتعامل معاه)
بدون مقدمات أو خواتيم.`;

    const batchSize = 5;
    for (let i = 0; i < userIds.length; i += batchSize) {
      const batchIds = userIds.slice(i, i + batchSize);
      const batch = batchIds.map(uid => {
        const info = daily[uid];
        return `- اليوزر: ${info.tag}\n  الآيدي الكامل: ${uid}\n  رسائله: ${(info.messages || []).join(' | ')}`;
      }).join('\n\n');

      const analysis = await askAI(summaryPrompt, [{ role: 'user', content: batch }], 1500, 0.65);
      const batchNum = Math.floor(i / batchSize) + 1;
      const totalBatches = Math.ceil(userIds.length / batchSize);
      if (analysis) {
        await sendLongDM(owner, `**دفعة ${batchNum} من ${totalBatches}:**\n` + analysis);
      }
      await new Promise(r => setTimeout(r, 1500));
    }

    await owner.send(`✅ **انتهى التقرير!** تم إرسال جميع الـ **${userIds.length}** عضو.`);
    saveDailyQueue({});
  } catch (err) {
    console.error('Daily report error:', err.message || err);
  }
}

async function notifyStaff(guild, ticketChannel, user, reasonText, isWaitAlert = false) {
  try {
    const config = loadConfig();
    const channelId = config.staffChannelId || DEFAULT_STAFF_CHANNEL_ID;
    const roleId = config.adminRoleId || DEFAULT_STAFF_ROLE_ID;

    const staffChannel = await guild.channels.fetch(channelId).catch(() => null);
    if (!staffChannel) return;

    const content = isWaitAlert
      ? `<@&${roleId}>\n⏳ **تنبيه قائمة الانتظار**\nفي شخص في قائمة الانتظار بالتذكرة: ${ticketChannel}\n👤 **العضو:** ${user.tag}\n⏰ **المدة:** أكثر من ${config.waitAlertMinutes || 2} دقيقة بدون دخول إداري\nيرجى استلام التكت والتعامل معاه.`
      : `<@&${roleId}>\n📌 **استدعاء للتذكرة:** ${ticketChannel}\n👤 **العضو:** ${user.tag}\n📝 **السبب:** ${reasonText}`;

    await staffChannel.send({
      content,
      allowedMentions: { roles: [roleId] }
    });
  } catch (err) {
    console.error('Staff Notify Error:', err.message || err);
  }
}

function scheduleWaitAlert(guild, ticketChannel, user) {
  const config = loadConfig();
  if (!config.waitAlertEnabled) return;
  if (ticketNotifiedSet.has(ticketChannel.id) || ticketWaitTimers.has(ticketChannel.id)) return;

  const waitMs = Math.max(1, Number(config.waitAlertMinutes || 2)) * 60 * 1000;
  const timer = setTimeout(async () => {
    ticketWaitTimers.delete(ticketChannel.id);
    if (ticketNotifiedSet.has(ticketChannel.id)) return;

    const stillExists = await guild.channels.fetch(ticketChannel.id).catch(() => null);
    if (!stillExists) return;

    const recent = await stillExists.messages.fetch({ limit: 15 }).catch(() => null);
    if (recent) {
      const humans = new Set(Array.from(recent.values()).filter(m => !m.author.bot).map(m => m.author.id));
      if (humans.size >= 2) return;
    }

    ticketNotifiedSet.add(ticketChannel.id);
    await notifyStaff(guild, stillExists, user, 'في قائمة الانتظار', true);
  }, waitMs);

  ticketWaitTimers.set(ticketChannel.id, timer);
}

function cancelWaitAlert(channelId) {
  const timer = ticketWaitTimers.get(channelId);
  if (timer) {
    clearTimeout(timer);
    ticketWaitTimers.delete(channelId);
  }
}

async function sendTicketTranscript(channel, deletedByUser) {
  try {
    const logChannel = channel.guild.channels.cache.find(
      c => c.name.toLowerCase() === 'ticket-log' && c.type === ChannelType.GuildText
    );
    if (!logChannel) return false;

    let allMessages = [];
    let lastId;
    while (true) {
      const options = { limit: 100 };
      if (lastId) options.before = lastId;
      const fetched = await channel.messages.fetch(options);
      if (fetched.size === 0) break;
      allMessages.push(...fetched.values());
      lastId = fetched.last().id;
      if (allMessages.length >= 1000) break;
    }

    allMessages.reverse();

    const lines = [
      `====================================`,
      `سجل التذكرة: #${channel.name}`,
      `انحذفت بواسطة: ${deletedByUser.tag} (${deletedByUser.id})`,
      `عدد الرسائل: ${allMessages.length}`,
      `التاريخ: ${new Date().toLocaleString('en-US', { timeZone: 'Asia/Qatar' })}`,
      `====================================\n`
    ];

    for (const msg of allMessages) {
      const time = new Date(msg.createdTimestamp).toLocaleString('en-US', { timeZone: 'Asia/Qatar' });
      const content = msg.content || '';
      const attachments = msg.attachments.map(a => a.url).join(' ');
      lines.push(`[${time}] ${msg.author.tag}: ${content} ${attachments}`.trim());
    }

    const buffer = Buffer.from(lines.join('\n'), 'utf8');
    const attachment = new AttachmentBuilder(buffer, { name: `${channel.name}-transcript.txt` });

    await logChannel.send({
      content: `📄 **تم حذف التذكرة:** \`#${channel.name}\`\n👤 **بواسطة:** ${deletedByUser.tag}\n💬 **عدد الرسائل:** ${allMessages.length}`,
      files: [attachment],
      allowedMentions: { parse: [] }
    });
    return true;
  } catch (err) {
    console.error('Transcript Error:', err.message || err);
    return false;
  }
}

async function getAvailableModels(apiKey) {
  if (availableModelsCache.length > 0) return availableModelsCache;

  const modelsRes = await fetch('https://api.groq.com/openai/v1/models', {
    headers: { 'Authorization': `Bearer ${apiKey}` }
  });
  if (!modelsRes.ok) throw new Error(`Groq models error: ${modelsRes.status}`);

  const modelsData = await modelsRes.json();
  const ids = (modelsData.data || [])
    .map(m => m.id)
    .filter(id => !id.includes('whisper') && !id.includes('tts') && !id.includes('guard') && !id.includes('orpheus'));

  ids.sort((a, b) => {
    const score = (id) => {
      if (id.includes('llama') && id.includes('70b')) return 1;
      if (id.includes('qwen')) return 2;
      if (id.includes('mixtral') || id.includes('gemma')) return 3;
      if (id.includes('llama') && id.includes('8b')) return 5;
      return 4;
    };
    return score(a) - score(b);
  });

  availableModelsCache = ids;
  return availableModelsCache;
}

async function attachImages(message, history) {
  const files = [...message.attachments.values()]
    .filter(a => /^image\/(png|jpe?g|webp)/.test(a.contentType || '') && a.size <= 4 * 1024 * 1024)
    .slice(0, 3);
  const parts = [];
  for (const file of files) {
    try {
      const res = await fetch(file.url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) continue;
      const data = Buffer.from(await res.arrayBuffer()).toString('base64');
      parts.push({ type: 'image_url', image_url: { url: `data:${file.contentType.split(';')[0]};base64,${data}` } });
    } catch {}
  }
  if (!parts.length) return history;
  const text = message.content.trim() || 'وش في الصورة؟';
  const last = history.map(h => h.role).lastIndexOf('user');
  const rest = last >= 0 ? history.filter((_, i) => i !== last) : history;
  return [...rest, { role: 'user', content: [{ type: 'text', text }, ...parts] }];
}

async function askAI(systemPrompt, historyMessages, maxTokens = 55, temperature = 0.65) {
  const targets = [];
  const hasImage = historyMessages.some(m => Array.isArray(m.content));
  if (hasImage && !process.env.GEMINI_API_KEY) return 'ما أقدر أشوف الصور الحين.';
  if (!hasImage && process.env.GROQ_API_KEY) {
    const models = await getAvailableModels(process.env.GROQ_API_KEY).catch(() => []);
    for (const model of models.filter(m => !exhaustedModels.has(m)).slice(0, 4)) {
      targets.push({ model, key: process.env.GROQ_API_KEY, url: 'https://api.groq.com/openai/v1/chat/completions' });
    }
  }
  if (process.env.GEMINI_API_KEY) {
    targets.push({ model: process.env.GEMINI_MODEL || 'gemini-3.8-flash', key: process.env.GEMINI_API_KEY, url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions' });
  }

  for (const { model, key, url } of targets) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: systemPrompt }, ...historyMessages],
          temperature,
          ...(url.includes('google') ? { max_tokens: Math.max(200, maxTokens), reasoning_effort: 'low' } : { max_tokens: maxTokens })
        }),
        signal: AbortSignal.timeout(20000)
      });
      if (response.status === 429) {
        exhaustedModels.add(model);
        setTimeout(() => exhaustedModels.delete(model), 3 * 60 * 1000);
        continue;
      }
      if (!response.ok) continue;
      const data = await response.json();
      const text = (data.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();
      if (text) return text.slice(0, 1900);
    } catch (err) {
      console.error(`خطأ مع الموديل ${model}:`, err.message);
    }
  }
  return '';
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMessageReactions
  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction]
});

process.on('unhandledRejection', (reason) => console.error('Unhandled Rejection:', reason));
process.on('uncaughtException', (err) => console.error('Uncaught Exception:', err));

client.once('clientReady', () => {
  console.log(`✅ بوت سيرفر doha شغال باسم: ${client.user.tag}`);

  setInterval(() => {
    const nowQatar = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Qatar' }));
    const dateKey = `${nowQatar.getFullYear()}-${nowQatar.getMonth() + 1}-${nowQatar.getDate()}`;
    if (nowQatar.getHours() === 23 && nowQatar.getMinutes() === 55 && lastReportDate !== dateKey) {
      lastReportDate = dateKey;
      sendDailySummaryReport(false);
    }
  }, 60 * 1000);
});

// ================= قبول / رفض البارتنر بالرياكشن (✅ ❌) =================
client.on('messageReactionAdd', async (reaction, user) => {
  if (user.bot) return;
  if (reaction.partial) {
    try { await reaction.fetch(); } catch { return; }
  }
  const msg = reaction.message;
  if (!msg.guild) return;

  const partnerData = pendingPartners.get(msg.id);
  if (!partnerData || partnerData.resolved) return;

  const emoji = reaction.emoji.name;
  if (emoji !== '✅' && emoji !== '❌') return;

  const config = loadConfig();
  const staffRoleId = config.adminRoleId || DEFAULT_STAFF_ROLE_ID;
  const member = await msg.guild.members.fetch(user.id).catch(() => null);
  const isOwner = process.env.OWNER_ID && user.id === process.env.OWNER_ID;
  const isStaff = isOwner || member?.roles?.cache?.has(staffRoleId) || member?.permissions?.has(PermissionFlagsBits.Administrator);
  if (!isStaff) return;

  partnerData.resolved = true;
  if (partnerData.timer) clearTimeout(partnerData.timer);

  const ticketChannel = await msg.guild.channels.fetch(partnerData.ticketChannelId).catch(() => null);

  if (emoji === '✅') {
    const publishChannelId = config.partnerPublishChannelId || DEFAULT_PARTNER_PUBLISH_CHANNEL_ID;
    const publishChannel = await msg.guild.channels.fetch(publishChannelId).catch(() => null);
    if (publishChannel) {
      const embed = new EmbedBuilder()
        .setTitle(partnerData.serverName)
        .setDescription(partnerData.adText.slice(0, 4000))
        .setColor(0x57F287);

      await publishChannel.send({
        embeds: [embed],
        allowedMentions: { parse: [] }
      }).catch(err => console.error('Publish partner error:', err.message));
    }

    if (ticketChannel) {
      await ticketChannel.send({
        content: `تمام، تم القبول بواسطة <@${user.id}> ✅\n\n${config.partnerText || DEFAULT_PARTNER_TEXT}`,
        allowedMentions: { users: [user.id], parse: ['everyone'] }
      }).catch(() => {});

      await ticketChannel.send({
        content: `<@${partnerData.userId}> تبي شي ثاني؟`,
        allowedMentions: { users: [partnerData.userId] }
      }).catch(() => {});

      awaitingCloseMap.set(ticketChannel.id, partnerData.userId);
    }

    await msg.reply({
      content: `✅ تم القبول بواسطة <@${user.id}>`,
      allowedMentions: { users: [user.id] }
    }).catch(() => {});
  } else if (emoji === '❌') {
    if (ticketChannel) {
      await ticketChannel.send({
        content: `❌ **تم الرفض بواسطة <@${user.id}>**\n<@${partnerData.userId}> تبي شي ثاني؟`,
        allowedMentions: { users: [user.id, partnerData.userId] }
      }).catch(() => {});
      awaitingCloseMap.set(ticketChannel.id, partnerData.userId);
    }

    await msg.reply({
      content: `❌ تم الرفض بواسطة <@${user.id}>`,
      allowedMentions: { users: [user.id] }
    }).catch(() => {});
  }

  pendingPartners.delete(msg.id);
});

// ================= مراقبة الصور المحذوفة فقط =================
client.on('messageDelete', async (message) => {
  if (!message.guild || message.author?.bot) return;
  const attachments = [...(message.attachments?.values() || [])];
  if (attachments.length === 0) return;

  const timeStr = new Date().toLocaleString('en-US', { timeZone: 'Asia/Qatar' });
  const channelName = message.channel?.name ? `#${message.channel.name}` : message.channelId;
  const authorTag = message.author ? `${message.author.tag} (${message.author.id})` : 'غير معروف';
  const urls = attachments.map(a => a.proxyURL || a.url).join('\n');

  const report =
    `🖼️ **صورة/مرفق محذوف!**\n` +
    `👤 **العضو:** ${authorTag}\n` +
    `📍 **الروم:** ${channelName}\n` +
    `⏰ **الوقت:** ${timeStr}\n` +
    `📎 **المرفقات المحذوفة:**\n${urls}`;

  await dmOwner(report);
});

client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild || !message.member) return;
  const config = loadConfig();
  const contentTrim = message.content.trim();
  const msgLower = contentTrim.toLowerCase();
  const isOwner = process.env.OWNER_ID && message.author.id === process.env.OWNER_ID;
  const staffRoleId = config.adminRoleId || DEFAULT_STAFF_ROLE_ID;
  const isAdmin =
    isOwner ||
    message.member.roles?.cache?.has(staffRoleId) ||
    message.member.permissions.has(PermissionFlagsBits.Administrator);

  if ((msgLower === '-daily' || msgLower === '-555') && isOwner) {
    await sendDailySummaryReport(true);
    return;
  }

  if (msgLower === '!setup-tickets' && isAdmin) {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('open_ticket').setLabel('فتح تذكرة جديدة').setStyle(ButtonStyle.Primary)
    );
    await message.channel.send({
      content: 'إذا عندك أي استفسار أو مشكلة في سيرفر doha، اضغط على الزر تحت عشان تفتح تذكرة.',
      components: [row],
      allowedMentions: { parse: [], repliedUser: false }
    });
    return;
  }

  if (isAdmin) {
    if (msgLower === '-pr') {
      await message.channel.send({ content: config.partnerText || DEFAULT_PARTNER_TEXT, allowedMentions: { parse: ['everyone'] } });
      return;
    }
    if (msgLower === '-ow') {
      await message.channel.send({ content: config.complaintTemplate || DEFAULT_COMPLAINT_TEMPLATE, allowedMentions: { parse: [] } });
      return;
    }
    if (msgLower === '-st') {
      await message.channel.send({ content: config.staffAppTemplate || DEFAULT_STAFF_APP_TEMPLATE, allowedMentions: { parse: [] } });
      return;
    }
    if (msgLower.startsWith('-ad ')) {
      const rawId = contentTrim.slice(4).trim().replace(/[<@!>]/g, '');
      if (/^\d{17,20}$/.test(rawId)) {
        try {
          await message.channel.permissionOverwrites.edit(rawId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
          await message.react('✅');
        } catch {
          await message.react('❌').catch(() => {});
        }
      }
      return;
    }
  }

  const isTicketChannel =
    message.channel.type === ChannelType.GuildText &&
    (
      message.channel.name?.startsWith('ticket-') ||
      message.channel.name?.toLowerCase().includes('partner') ||
      message.channel.name?.toLowerCase().includes('support') ||
      message.channel.name?.includes('بارتنر') ||
      message.channel.name?.includes('شكوى')
    );

  if (!isTicketChannel) {
    recordUserStyle(message.author, message.content);
    return;
  }

  // ===== إغلاق التكت السريع بعد "تبي شي ثاني؟" =====
  if (awaitingCloseMap.has(message.channel.id)) {
    const waitingUserId = awaitingCloseMap.get(message.channel.id);
    const isNoThanks =
      msgLower === 'لا' || msgLower === 'لا شكرا' || msgLower === 'لا مشكور' ||
      msgLower.includes('لا يعطيك العافيه') || msgLower.includes('لا مشكور') ||
      msgLower.includes('ما تقصر') || msgLower.includes('ماتقصر') ||
      msgLower === 'مشكور' || msgLower === 'شكرا' || msgLower === 'يعطيك العافيه' ||
      msgLower === 'يعطيك العافية' || msgLower === 'بس مشكور' || msgLower === 'لا بس';

    if (isNoThanks && (message.author.id === waitingUserId || !isAdmin)) {
      awaitingCloseMap.delete(message.channel.id);
      cancelWaitAlert(message.channel.id);
      await message.reply({ content: 'الله يحفظك 🤍', allowedMentions: { parse: [], repliedUser: false } });
      await sendTicketTranscript(message.channel, message.author);
      setTimeout(() => message.channel.delete().catch(() => {}), 3000);
      return;
    }
  }

  if (isAdmin) {
    if (msgLower === '-close') {
      cancelWaitAlert(message.channel.id);
      for (const [id, ow] of message.channel.permissionOverwrites.cache) {
        if (ow.type === 1 && id !== client.user.id) {
          await message.channel.permissionOverwrites.edit(id, { ViewChannel: false, SendMessages: false }).catch(() => {});
        }
      }
      const manageRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('reopen_ticket').setLabel('فتح التذكرة').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('delete_ticket').setLabel('حذف التذكرة نهائياً').setStyle(ButtonStyle.Danger)
      );
      await message.channel.send({ content: `🔒 تم قفل التذكرة عن الجميع بواسطة ${message.author.tag}.`, components: [manageRow], allowedMentions: { parse: [] } });
      return;
    }
    if (msgLower === '-delete') {
      cancelWaitAlert(message.channel.id);
      await message.reply('📄 جاري حفظ سجل التذكرة وإرساله لـ `ticket-log` وحذف الروم...');
      if (!await sendTicketTranscript(message.channel, message.author)) {
        await message.channel.send('⚠️ ما انحفظ السجل، ما حذفت التذكرة.');
        return;
      }
      setTimeout(() => message.channel.delete().catch(() => {}), 2500);
      return;
    }
    if (msgLower === '-take') {
      staffTickets.add(message.channel.id);
      ticketNotifiedSet.add(message.channel.id);
      cancelWaitAlert(message.channel.id);
      await message.reply({ content: 'تم استلام التذكرة من الإدارة. لإعادة تشغيل البوت اكتب -ai.', allowedMentions: { parse: [] } });
      return;
    }
    if (msgLower === '-ai') {
      staffTickets.delete(message.channel.id);
      await message.reply({ content: 'رجعنا، جاهز أكمل معاكم.', allowedMentions: { parse: [] } });
      return;
    }
  }

  // ===== تحديث عقلية التكت (support / complaint / partner) =====
  const detectedMode = detectTicketMode(message.channel.name, msgLower);
  if (detectedMode === 'partner' || !ticketModes.has(message.channel.id)) {
    ticketModes.set(message.channel.id, detectedMode);
  }
  const currentMode = ticketModes.get(message.channel.id) || 'support';

  // حفظ آخر رابط أرسله العضو (لو أرسل الرابط أولاً ثم كتب "بارتنر" بعده)
  if (hasAnyUrl(contentTrim)) {
    pendingPartnerAds.set(message.channel.id, contentTrim);
  }

  // ===== سحب رسالة البارتنر وإرسالها لروم المراجعة =====
  const isDiscordInvite = /(?:discord\.gg|discord\.com\/invite|discordapp\.com\/invite)\/[a-zA-Z0-9-]+/i.test(contentTrim);
  const isPartnerWithUrl = currentMode === 'partner' && hasAnyUrl(contentTrim);
  const saidPartnerAfterUrl =
    (msgLower.includes('بارتنر') || msgLower.includes('شراكه') || msgLower.includes('شراكة') || msgLower.includes('partner')) &&
    pendingPartnerAds.has(message.channel.id);

  if (isDiscordInvite || isPartnerWithUrl || saidPartnerAfterUrl) {
    const adText = (isDiscordInvite || isPartnerWithUrl) ? contentTrim : pendingPartnerAds.get(message.channel.id);
    pendingPartnerAds.delete(message.channel.id);
    const ok = await submitPartnerForReview(message, adText, config, staffRoleId);
    if (ok) {
      await message.reply({ content: 'أبشر، وصلت رسالتك وأرسلتها للإدارة للمراجعة.', allowedMentions: { parse: [], repliedUser: false } });
      return;
    }
  }

  if (!staffTickets.has(message.channel.id) && !isAdmin) {
    scheduleWaitAlert(message.guild, message.channel, message.author);
  }
  if (isAdmin) {
    ticketNotifiedSet.add(message.channel.id);
    cancelWaitAlert(message.channel.id);
  }

  if (
    msgLower.includes('ابي اداري') || msgLower.includes('أبي إداري') ||
    msgLower.includes('ابي الاداره') || msgLower.includes('ابي الإدارة') ||
    msgLower.includes('نادي الاداره') || msgLower.includes('استدعاء') ||
    msgLower.includes('منشن الاداره') || msgLower.includes('منشن ستاف') ||
    msgLower === 'ستاف' || msgLower === 'staff'
  ) {
    cancelWaitAlert(message.channel.id);
    ticketNotifiedSet.add(message.channel.id);
    await notifyStaff(message.guild, message.channel, message.author, contentTrim.slice(0, 150));
    await message.reply({ content: 'أبشر، منشنت الستاف في رومهم الحين.', allowedMentions: { parse: [], repliedUser: false } });
    return;
  }

  if (msgLower === 'شكوى' || msgLower.includes('ابي اشتكي') || msgLower.includes('أبي أشتكي') || msgLower.includes('بشتكي') || msgLower.includes('شكوى على')) {
    ticketModes.set(message.channel.id, 'complaint');
    await message.reply({ content: `أبشر، عبّ هذا النموذج:\n\n${config.complaintTemplate || DEFAULT_COMPLAINT_TEMPLATE}`, allowedMentions: { parse: [], repliedUser: false } });
    await notifyStaff(message.guild, message.channel, message.author, 'شكوى جديدة في التذكرة');
    return;
  }

  if (msgLower.includes('تقديم اداره') || msgLower.includes('تقديم إدارة') || msgLower.includes('ابي اقدم') || msgLower.includes('أبي أقدم') || msgLower.includes('اصير اداري') || msgLower.includes('أصير إداري')) {
    await message.reply({ content: `حياك الله، عبّ هذا النموذج والإدارة بتراجع طلبك:\n\n${config.staffAppTemplate || DEFAULT_STAFF_APP_TEMPLATE}`, allowedMentions: { parse: [], repliedUser: false } });
    await notifyStaff(message.guild, message.channel, message.author, 'تقديم على الإدارة');
    return;
  }

  if (config.autoReplies && config.autoReplies[msgLower]) {
    await message.reply({ content: config.autoReplies[msgLower], allowedMentions: { parse: [], repliedUser: false } });
    return;
  }

  if (!config.aiEnabled || staffTickets.has(message.channel.id)) return;

  try {
    recordUserStyle(message.author, message.content);
    const fetchedMessages = await message.channel.messages.fetch({ limit: 15 });
    await message.channel.sendTyping();

    const historyMessages = Array.from(fetchedMessages.values())
      .reverse()
      .filter(m => (m.content?.trim() || m.attachments.size) && (!m.author.bot || m.author.id === client.user.id))
      .slice(-10)
      .map(m => ({
        role: m.author.bot ? 'assistant' : 'user',
        content: m.content?.trim() || '[صورة]'
      }));

    // برومبت محترم وعاقل بدون أي استهبال، يتغيّر حسب نوع التكت
    let modePrompt = '';
    if (currentMode === 'partner') {
      modePrompt = `انت مسؤول البارتنر (الشراكات) في سيرفر doha في ديسكورد.
رد بلهجة قطرية محترمة ومختصرة جداً (كلمتين إلى 8 كلمات). ممنوع الاستهبال أو المزح أو الفصحى.
- إذا سلّم -> عليكم السلام، بخير الحمدلله، شلونك؟
- إذا قال بارتنر أو شراكة -> حياك الله، كم عدد أعضاء سيرفرك؟
- إذا قال عدد الأعضاء -> طيب ارسل إعلان السيرفر مع الرابط خلني أشوفه.
خذ واعطِ معاه بهدوء لين يرسل الرابط.`;
    } else if (currentMode === 'complaint') {
      modePrompt = `انت مسؤول الشكاوى في سيرفر doha في ديسكورد.
رد بلهجة قطرية محترمة ومختصرة جداً (كلمتين إلى 8 كلمات). ممنوع الاستهبال أو المزح أو الفصحى.
اسأله عن اسم أو منشن الشخص، وسبب الشكوى، وهل عنده دليل.`;
    } else {
      modePrompt = `انت موظف الدعم الفني (سبورت) في سيرفر doha في ديسكورد.
رد بلهجة قطرية محترمة ومختصرة جداً (كلمتين إلى 8 كلمات). ممنوع الاستهبال أو الكلام العشوائي أو الفصحى.
- إذا سلّم -> عليكم السلام، حياك الله، شلون أقدر أساعدك؟
- إذا أرسل رابط -> إذا قصدك بارتنر اكتب "بارتنر"، أو وضح طلبك لو سمحت.
- أي استفسار عادي -> اسمعه وساعده باختصار ووضوح.`;
    }

    const replyText = await askAI(modePrompt, await attachImages(message, historyMessages), 55, 0.65);
    if (!replyText) return;

    await message.reply({
      content: replyText,
      allowedMentions: { parse: [], repliedUser: false }
    });
  } catch (error) {
    console.error('AI Error:', error.message || error);
  }
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isButton()) return;
  const config = loadConfig();
  const staffRoleId = config.adminRoleId || DEFAULT_STAFF_ROLE_ID;

  const isStaff =
    interaction.user.id === process.env.OWNER_ID ||
    interaction.member?.roles.cache.has(staffRoleId) ||
    interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
  if (['reopen_ticket', 'delete_ticket'].includes(interaction.customId) && !isStaff) {
    return interaction.reply({ content: 'هذا الزر للإدارة فقط.', ephemeral: true });
  }

  if (interaction.customId === 'open_ticket') {
    await interaction.deferReply({ ephemeral: true });
    const cleanName = interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '') || 'user';
    const channelName = `ticket-${cleanName}-${interaction.user.id.slice(-4)}`;
    const existing = interaction.guild.channels.cache.find(c => c.name.startsWith('ticket-') && c.topic === interaction.user.id);
    if (existing) return interaction.editReply(`عندك تذكرة مفتوحة بالفعل: ${existing}`);

    try {
      const overwrites = [
        { id: interaction.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] },
        { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels] },
        { id: staffRoleId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] }
      ];

      const ticketChannel = await interaction.guild.channels.create({
        name: channelName,
        topic: interaction.user.id,
        type: ChannelType.GuildText,
        parent: config.ticketCategoryId || null,
        permissionOverwrites: overwrites
      });

      const closeRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('close_ticket').setLabel('قفل التذكرة').setStyle(ButtonStyle.Secondary)
      );

      await ticketChannel.send({
        content: `حياك الله ${interaction.user.username} في تذاكر سيرفر doha، اكتب اللي في خاطرك.`,
        components: [closeRow],
        allowedMentions: { parse: [], repliedUser: false }
      });

      scheduleWaitAlert(interaction.guild, ticketChannel, interaction.user);
      await interaction.editReply(`تم فتح تذكرتك بنجاح: ${ticketChannel}`);
    } catch {
      await interaction.editReply('صار خطأ أثناء فتح التذكرة، تأكد من صلاحيات البوت.');
    }
  }

  if (interaction.customId === 'close_ticket') {
    cancelWaitAlert(interaction.channel.id);
    for (const [id, ow] of interaction.channel.permissionOverwrites.cache) {
      if (ow.type === 1 && id !== client.user.id) {
        await interaction.channel.permissionOverwrites.edit(id, { ViewChannel: false, SendMessages: false }).catch(() => {});
      }
    }
    const manageRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('reopen_ticket').setLabel('فتح التذكرة').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('delete_ticket').setLabel('حذف التذكرة نهائياً').setStyle(ButtonStyle.Danger)
    );
    await interaction.reply({ content: `🔒 تم قفل التذكرة عن الجميع (باستثناء الإدارة) بواسطة ${interaction.user.tag}.`, components: [manageRow] });
  }

  if (interaction.customId === 'reopen_ticket') {
    for (const [id, ow] of interaction.channel.permissionOverwrites.cache) {
      if (ow.type === 1 && id !== client.user.id) {
        await interaction.channel.permissionOverwrites.edit(id, { ViewChannel: true, SendMessages: true }).catch(() => {});
      }
    }
    await interaction.reply(`🔓 تمت إعادة فتح التذكرة بواسطة ${interaction.user.tag}.`);
  }

  if (interaction.customId === 'delete_ticket') {
    cancelWaitAlert(interaction.channel.id);
    await interaction.reply('📄 جاري حفظ سجل التذكرة بالكامل وإرساله لـ `ticket-log`، وبعدها بيتم الحذف...');
    if (!await sendTicketTranscript(interaction.channel, interaction.user)) {
      await interaction.followUp('⚠️ ما انحفظ السجل، ما حذفت التذكرة.');
      return;
    }
    setTimeout(() => interaction.channel.delete().catch(() => {}), 2500);
  }
});

// ================= لوحة التحكم الخاصة =================
const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

app.get('/ping', (req, res) => res.send('doha bot is alive!'));

function requireOwnerAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Basic ')) {
    res.setHeader('WWW-Authenticate', 'Basic realm="Doha Bot Private Dashboard"');
    return res.status(401).send('اللوحة خاصة بالمالك فقط — يرجى إدخال كلمة السر.');
  }
  const decoded = Buffer.from(authHeader.slice(6), 'base64').toString('utf8');
  const pass = decoded.slice(decoded.indexOf(':') + 1);
  if (!DASHBOARD_PASSWORD || pass !== DASHBOARD_PASSWORD) {
    res.setHeader('WWW-Authenticate', 'Basic realm="Doha Bot Private Dashboard"');
    return res.status(401).send('كلمة السر غير صحيحة!');
  }
  next();
}

app.get('/', requireOwnerAuth, (req, res) => {
  const config = loadConfig();
  const autoRepliesText = Object.entries(config.autoReplies || {}).map(([k, v]) => `${k} = ${v}`).join('\n');

  res.send(`
    <!DOCTYPE html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>لوحة تحكم بوت doha الخاصة</title>
      <style>
        body { font-family: Tahoma, Arial, sans-serif; background: #141517; color: #f2f3f5; padding: 20px; max-width: 760px; margin: auto; }
        .card { background: #1e1f22; border: 1px solid #2b2d31; border-radius: 12px; padding: 20px; margin-bottom: 18px; }
        h2 { color: #5865f2; margin-top: 0; }
        h3 { color: #dbdee1; margin-top: 0; font-size: 16px; border-bottom: 1px solid #2b2d31; padding-bottom: 8px; }
        label { display: block; margin-top: 12px; font-weight: bold; font-size: 14px; }
        input[type=text], input[type=number], textarea { width: 100%; padding: 10px; margin-top: 5px; background: #2b2d31; color: #fff; border: 1px solid #4e5058; border-radius: 6px; box-sizing: border-box; font-family: inherit; }
        .row { display: flex; gap: 15px; flex-wrap: wrap; }
        .col { flex: 1; min-width: 220px; }
        .check { display: flex; align-items: center; gap: 8px; margin-top: 12px; font-weight: bold; }
        .check input { width: 18px; height: 18px; }
        button { padding: 12px 24px; background: #5865f2; color: #fff; border: none; border-radius: 6px; cursor: pointer; font-size: 15px; font-weight: bold; }
        button:hover { background: #4752c4; }
        .note { font-size: 12px; color: #949ba4; margin-top: 4px; display: block; }
      </style>
    </head>
    <body>
      <div class="card">
        <h2>لوحة التحكم الخاصة — بوت سيرفر doha</h2>
        <span class="note">محمية بكلمة سر • أي تعديل تحفظه يشتغل فوراً بدون إعادة تشغيل</span>
      </div>
      <form method="POST" action="/save">
        <div class="card">
          <h3>التحكم السريع</h3>
          <label class="check"><input type="checkbox" name="aiEnabled" ${config.aiEnabled ? 'checked' : ''}> تفعيل الذكاء الاصطناعي في التكتات</label>
          <label class="check"><input type="checkbox" name="waitAlertEnabled" ${config.waitAlertEnabled ? 'checked' : ''}> تفعيل تنبيه قائمة الانتظار التلقائي</label>
          <label>مدة الانتظار قبل منشن الستاف (بالدقائق):</label>
          <input type="number" name="waitAlertMinutes" min="1" max="60" value="${esc(config.waitAlertMinutes || 2)}">
        </div>
        <div class="card">
          <h3>الآيديات الأساسية</h3>
          <div class="row">
            <div class="col"><label>آيدي روم الإدارة:</label><input type="text" name="staffChannelId" value="${esc(config.staffChannelId || DEFAULT_STAFF_CHANNEL_ID)}"></div>
            <div class="col"><label>آيدي رتبة الستاف:</label><input type="text" name="adminRoleId" value="${esc(config.adminRoleId || DEFAULT_STAFF_ROLE_ID)}"></div>
          </div>
          <div class="row">
            <div class="col"><label>آيدي روم مراجعة البارتنر:</label><input type="text" name="partnerReviewChannelId" value="${esc(config.partnerReviewChannelId || DEFAULT_PARTNER_REVIEW_CHANNEL_ID)}"></div>
            <div class="col"><label>آيدي روم نشر البارتنر:</label><input type="text" name="partnerPublishChannelId" value="${esc(config.partnerPublishChannelId || DEFAULT_PARTNER_PUBLISH_CHANNEL_ID)}"></div>
          </div>
          <label>آيدي الكاتيجوري للتذاكر:</label>
          <input type="text" name="ticketCategoryId" value="${esc(config.ticketCategoryId || '')}">
        </div>
        <div class="card">
          <h3>نصوص الأوامر والنماذج</h3>
          <label>رسالة البارتنر (-pr):</label><textarea name="partnerText" rows="5">${esc(config.partnerText || DEFAULT_PARTNER_TEXT)}</textarea>
          <label>نموذج الشكوى (-ow):</label><textarea name="complaintTemplate" rows="5">${esc(config.complaintTemplate || DEFAULT_COMPLAINT_TEMPLATE)}</textarea>
          <label>نموذج تقديم الإدارة (-st):</label><textarea name="staffAppTemplate" rows="5">${esc(config.staffAppTemplate || DEFAULT_STAFF_APP_TEMPLATE)}</textarea>
        </div>
        <div class="card">
          <h3>الردود التلقائية</h3>
          <textarea name="autoReplies" rows="5">${esc(autoRepliesText)}</textarea>
          <span class="note">كل سطر: الكلمة = الرد</span>
        </div>
        <button type="submit">💾 حفظ جميع التعديلات فوراً</button>
      </form>
    </body>
    </html>
  `);
});

app.post('/save', requireOwnerAuth, (req, res) => {
  const newAutoReplies = {};
  for (const line of (req.body.autoReplies || '').split('\n')) {
    const [key, ...valParts] = line.split('=');
    if (key && valParts.length > 0) newAutoReplies[key.trim().toLowerCase()] = valParts.join('=').trim();
  }
  saveConfig({
    aiEnabled: req.body.aiEnabled === 'on',
    waitAlertEnabled: req.body.waitAlertEnabled === 'on',
    waitAlertMinutes: Math.max(1, parseInt(req.body.waitAlertMinutes, 10) || 2),
    staffChannelId: (req.body.staffChannelId || DEFAULT_STAFF_CHANNEL_ID).trim(),
    adminRoleId: (req.body.adminRoleId || DEFAULT_STAFF_ROLE_ID).trim(),
    partnerReviewChannelId: (req.body.partnerReviewChannelId || DEFAULT_PARTNER_REVIEW_CHANNEL_ID).trim(),
    partnerPublishChannelId: (req.body.partnerPublishChannelId || DEFAULT_PARTNER_PUBLISH_CHANNEL_ID).trim(),
    ticketCategoryId: (req.body.ticketCategoryId || '').trim(),
    partnerText: (req.body.partnerText || '').trim() || DEFAULT_PARTNER_TEXT,
    complaintTemplate: (req.body.complaintTemplate || '').trim() || DEFAULT_COMPLAINT_TEMPLATE,
    staffAppTemplate: (req.body.staffAppTemplate || '').trim() || DEFAULT_STAFF_APP_TEMPLATE,
    aiSystemPrompt: '',
    autoReplies: newAutoReplies
  });
  res.send('<script>alert("تم حفظ التعديلات بنجاح!"); window.location="/";</script>');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🌐 لوحة تحكم doha شغالة على البورت ${PORT}`));

const token = process.env.DISCORD_TOKEN || process.env.TOKEN;
console.log('⏳ جاري تسجيل الدخول إلى ديسكورد...');
client.on('debug', info => console.log('[DEBUG]', info));
if (!token) console.error('❌ التوكن غير موجود!');
else client.login(token).catch(err => console.error('❌ ERROR في تسجيل الدخول:', err));
