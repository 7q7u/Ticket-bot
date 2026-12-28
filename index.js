const {
  Client,
  GatewayIntentBits,
  ChannelType,
  PermissionFlagsBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  AttachmentBuilder
} = require('discord.js');
const express = require('express');
const fs = require('fs');
const path = require('path');

// آيديات افتراضية (تقدر تغيرها من الموقع الخاص فيك)
const DEFAULT_STAFF_CHANNEL_ID = '1586054550601732290';
const DEFAULT_STAFF_ROLE_ID = '1586054395408154727';

// كلمة سر الموقع الخاص فيك (يفضل تحطها في Render باسم DASHBOARD_PASSWORD)
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'doha2026';

// ملفات الإعدادات والذاكرة
const configPath = path.join(__dirname, 'config.json');
const memoryPath = path.join(__dirname, 'memory.json');
const usersMemoryPath = path.join(__dirname, 'users_memory.json');
const dailyQueuePath = path.join(__dirname, 'daily_queue.json');

let availableModelsCache = [];
let exhaustedModels = new Set();
let lastReportDate = '';

// تخزين مؤقتات الدقيقتين للتكتات المفتوحة (عشان ما يتكرر التنبيه أو ينلغي لو دخل إداري)
const ticketWaitTimers = new Map();
const ticketNotifiedSet = new Set();

// النصوص الافتراضية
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

function loadMemory() {
  return loadJSON(memoryPath, []);
}
function saveMemory(mem) {
  saveJSON(memoryPath, mem.slice(-25));
}

function loadUsersMemory() {
  return loadJSON(usersMemoryPath, {});
}
function saveUsersMemory(data) {
  saveJSON(usersMemoryPath, data);
}

function loadDailyQueue() {
  return loadJSON(dailyQueuePath, {});
}
function saveDailyQueue(data) {
  saveJSON(dailyQueuePath, data);
}

// استدعاء رتبة الستاف في روم الإدارة
async function notifyStaff(guild, ticketChannel, user, reasonText, isWaitAlert = false) {
  try {
    const config = loadConfig();
    const channelId = config.staffChannelId || DEFAULT_STAFF_CHANNEL_ID;
    const roleId = config.adminRoleId || DEFAULT_STAFF_ROLE_ID;

    const staffChannel = await guild.channels.fetch(channelId).catch(() => null);
    if (!staffChannel) {
      console.warn('⚠️ ما لقيت روم الإدارة بالآيدي:', channelId);
      return;
    }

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

// جدولة تنبيه الدقيقتين للتكت
function scheduleWaitAlert(guild, ticketChannel, user) {
  const config = loadConfig();
  if (!config.waitAlertEnabled) return;
  if (ticketNotifiedSet.has(ticketChannel.id) || ticketWaitTimers.has(ticketChannel.id)) return;

  const waitMs = Math.max(1, Number(config.waitAlertMinutes || 2)) * 60 * 1000;
  const timer = setTimeout(async () => {
    ticketWaitTimers.delete(ticketChannel.id);
    if (ticketNotifiedSet.has(ticketChannel.id)) return;

    // تأكد إن التكت للحين موجود
    const stillExists = await guild.channels.fetch(ticketChannel.id).catch(() => null);
    if (!stillExists) return;

    // تأكد إنه ما دخل شخص ثاني غير صاحب التكت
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

// إلغاء تنبيه الانتظار لو دخل إداري أو انقفل التكت
function cancelWaitAlert(channelId) {
  const timer = ticketWaitTimers.get(channelId);
  if (timer) {
    clearTimeout(timer);
    ticketWaitTimers.delete(channelId);
  }
}

// تسجيل نشاط العضو وأسلوبه بصمت من جميع الرومات
function recordUserStyle(user, content) {
  if (!content || content.trim().length < 1) return;
  const cleanText = content.trim().slice(0, 120);

  const usersMem = loadUsersMemory();
  if (!usersMem[user.id]) usersMem[user.id] = [];
  usersMem[user.id].push(cleanText);
  usersMem[user.id] = usersMem[user.id].slice(-10);
  saveUsersMemory(usersMem);

  const daily = loadDailyQueue();
  if (!daily[user.id]) {
    daily[user.id] = { tag: user.tag, messages: [] };
  }
  daily[user.id].tag = user.tag;
  daily[user.id].messages.push(cleanText);
  daily[user.id].messages = daily[user.id].messages.slice(-10);
  saveDailyQueue(daily);
}

// جلب وتخزين كل رسائل التكت وإرسالها لروم ticket-log قبل الحذف
async function sendTicketTranscript(channel, deletedByUser) {
  try {
    const logChannel = channel.guild.channels.cache.find(
      c => c.name.toLowerCase() === 'ticket-log' && c.type === ChannelType.GuildText
    );
    if (!logChannel) {
      console.warn('⚠️ ما لقيت روم اسمه ticket-log عشان أرسل السجل!');
      return;
    }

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
  } catch (err) {
    console.error('Transcript Error:', err.message || err);
  }
}

// ترتيب الموديلات بالأفضل في العربي واللهجة الخليجية (70b و qwen أولاً، 8b آخر شي)
async function getAvailableModels(apiKey) {
  if (availableModelsCache.length > 0) return availableModelsCache;

  const modelsRes = await fetch('https://api.groq.com/openai/v1/models', {
    headers: { 'Authorization': `Bearer ${apiKey}` }
  });
  if (!modelsRes.ok) {
    throw new Error(`فشل جلب الموديلات من Groq: ${modelsRes.status}`);
  }
  const modelsData = await modelsRes.json();
  const ids = (modelsData.data || [])
    .map(m => m.id)
    .filter(id => !id.includes('whisper') && !id.includes('tts') && !id.includes('guard'));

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
  console.log(`⚡ الموديلات الجاهزة: ${availableModelsCache.join(', ')}`);
  return availableModelsCache;
}

// دالة استدعاء Groq API مع التبديل التلقائي لو خلص حد موديل (429)
async function askAI(systemPrompt, historyMessages, maxTokens = 120, temperature = 0.75) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error('GROQ_API_KEY غير موجود في Environment Variables!');

  const allModels = await getAvailableModels(apiKey);
  const candidates = allModels.filter(m => !exhaustedModels.has(m));
  if (candidates.length === 0) exhaustedModels.clear();
  const toTry = candidates.length > 0 ? candidates : allModels;

  for (const model of toTry) {
    try {
      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            ...historyMessages
          ],
          temperature,
          max_tokens: maxTokens
        })
      });

      if (!response.ok) {
        if (response.status === 429) {
          exhaustedModels.add(model);
          setTimeout(() => exhaustedModels.delete(model), 15 * 60 * 1000);
          continue;
        }
        const errText = await response.text();
        throw new Error(`Groq Error ${response.status} (${model}): ${errText}`);
      }

      const data = await response.json();
      const text = data.choices?.[0]?.message?.content?.trim();
      if (text) return text;
    } catch (err) {
      console.error(`خطأ مع الموديل ${model}:`, err.message);
    }
  }
  throw new Error('جميع موديلات Groq وصلت للحد أو صار فيها خطأ مؤقت.');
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

// إرسال التقرير اليومي على دفعات (5 أعضاء في كل رسالة) للمالك فقط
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

    await owner.send(`📊 **التقرير اليومي لأعضاء سيرفر doha** (العدد الكلي: **${userIds.length}** عضو) — برسلهم لك على دفعات عشان ما ينقص ولا واحد:`);

    const batchSize = 5;
    const summaryPrompt = `انت خوي ومساعد شخصي ذكي لمدير سيرفر ديسكورد اسمه doha، وكلامك كله باللهجة القطرية/الخليجية العامية 100% وممنوع الفصحى.
ملاحظة مهمة: إذا شفت رسائل تبدأ بـ (ش + اسم، س، وقف، تخطي، play، skip، stop) هذي أوامر بوتات أغاني مو سوالف ولا تحدي! يعني "ش اسمعك راشد" معناها يشغل أغنية اسمعك لراشد الماجد، فحلل ذوقه وجوه منها.

المطلوب: اكتب تحليل واضح ومختصر لكل عضو في القائمة (لا تنسَ ولا عضو ولا تقص أي رقم من الآيدي!):
لكل عضو اكتب بهالشكل بالضبط:
👤 **اليوزر:** (الاسم) | **الآيدي:** (الآيدي كامل بدون نقص)
- **جوه وأسلوبه:** (شلون أسلوبه في السيرفر + ذوقه في الأغاني لو يسمع)
- **كيف تتعامل معاه:** (عط المدير طريقة واضحة وعملية شلون يتعامل معاه ويكسب وده أو يضبطه لو جاه خاص أو تكت)

بدون مقدمات أو خواتيم.`;

    for (let i = 0; i < userIds.length; i += batchSize) {
      const batchIds = userIds.slice(i, i + batchSize);
      const lines = batchIds.map(uid => {
        const info = daily[uid];
        const msgs = (info.messages || []).join(' | ');
        return `- اليوزر: ${info.tag}\n  الآيدي الكامل: ${uid}\n  رسائله: ${msgs}`;
      });

      const batchNumber = Math.floor(i / batchSize) + 1;
      const totalBatches = Math.ceil(userIds.length / batchSize);

      const analysis = await askAI(
        summaryPrompt,
        [{ role: 'user', content: lines.join('\n\n') }],
        1500,
        0.65
      );

      const header = `**دفعة ${batchNumber} من ${totalBatches}:**\n`;
      await sendLongDM(owner, header + analysis);
      await new Promise(r => setTimeout(r, 1500));
    }

    await owner.send(`✅ **انتهى التقرير اليومي!** تم تحليل وإرسال جميع الـ **${userIds.length}** عضو كاملين.`);
    saveDailyQueue({});
    console.log(`✅ تم إرسال التقرير اليومي كامل (${userIds.length} عضو) للمالك.`);
  } catch (err) {
    console.error('Daily report error:', err.message || err);
  }
}

// إعداد بوت ديسكورد
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

process.on('unhandledRejection', (reason) => console.error('Unhandled Rejection:', reason));
process.on('uncaughtException', (err) => console.error('Uncaught Exception:', err));

client.once('clientReady', () => {
  console.log(`✅ بوت سيرفر doha الفخم شغال وجاهز باسم: ${client.user.tag}`);

  setInterval(() => {
    const nowQatar = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Qatar' }));
    const dateKey = `${nowQatar.getFullYear()}-${nowQatar.getMonth() + 1}-${nowQatar.getDate()}`;
    if (nowQatar.getHours() === 23 && nowQatar.getMinutes() === 55 && lastReportDate !== dateKey) {
      lastReportDate = dateKey;
      sendDailySummaryReport(false);
    }
  }, 60 * 1000);
});

client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild) return;
  const config = loadConfig();
  const contentTrim = message.content.trim();
  const msgLower = contentTrim.toLowerCase();
  const isOwner = process.env.OWNER_ID && message.author.id === process.env.OWNER_ID;
  const staffRoleId = config.adminRoleId || DEFAULT_STAFF_ROLE_ID;
  const isAdmin =
    isOwner ||
    message.member.roles.cache.has(staffRoleId) ||
    message.member.permissions.has(PermissionFlagsBits.Administrator);

  // 1) أمر التقرير اليومي (للمالك فقط)
  if (msgLower === '!daily-report' && isOwner) {
    await sendDailySummaryReport(true);
    return;
  }

  // 2) أمر إرسال زر فتح التذكرة (للإدارة فقط)
  if (msgLower === '!setup-tickets' && isAdmin) {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('open_ticket')
        .setLabel('فتح تذكرة جديدة')
        .setStyle(ButtonStyle.Primary)
    );
    await message.channel.send({
      content: 'إذا عندك أي استفسار أو مشكلة في سيرفر doha، اضغط على الزر تحت عشان تفتح تذكرة.',
      components: [row],
      allowedMentions: { parse: [], repliedUser: false }
    });
    return;
  }

  // 3) أوامر الإدارة المختصرة (تبدأ بـ -)
  if (isAdmin) {
    if (msgLower === '-pr') {
      await message.channel.send({
        content: config.partnerText || DEFAULT_PARTNER_TEXT,
        allowedMentions: { parse: ['everyone'] }
      });
      return;
    }

    if (msgLower === '-ow') {
      await message.channel.send({
        content: config.complaintTemplate || DEFAULT_COMPLAINT_TEMPLATE,
        allowedMentions: { parse: [] }
      });
      return;
    }

    if (msgLower === '-st') {
      await message.channel.send({
        content: config.staffAppTemplate || DEFAULT_STAFF_APP_TEMPLATE,
        allowedMentions: { parse: [] }
      });
      return;
    }

    if (msgLower.startsWith('-ad ')) {
      const rawId = contentTrim.slice(4).trim().replace(/[<@!>]/g, '');
      if (/^\d{17,20}$/.test(rawId)) {
        try {
          await message.channel.permissionOverwrites.edit(rawId, {
            ViewChannel: true,
            SendMessages: true,
            ReadMessageHistory: true
          });
          await message.react('✅');
        } catch (err) {
          console.error('Add user error:', err.message);
          await message.react('❌').catch(() => {});
        }
      }
      return;
    }
  }

  const isTicketChannel =
    message.channel.name &&
    (message.channel.name.startsWith('ticket-') || message.channel.name.startsWith('closed-'));

  // 4) أوامر قفل وحذف التكت (للإدارة داخل التكت)
  if (isTicketChannel && isAdmin) {
    if (msgLower === '-close') {
      cancelWaitAlert(message.channel.id);
      const overwrites = message.channel.permissionOverwrites.cache;
      for (const [id] of overwrites) {
        if (id !== message.guild.id && id !== staffRoleId && id !== client.user.id) {
          await message.channel.permissionOverwrites.edit(id, { ViewChannel: false, SendMessages: false }).catch(() => {});
        }
      }
      const manageRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('reopen_ticket').setLabel('فتح التذكرة').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('delete_ticket').setLabel('حذف التذكرة نهائياً').setStyle(ButtonStyle.Danger)
      );
      await message.channel.send({
        content: `🔒 تم قفل التذكرة عن الجميع بواسطة ${message.author.tag}.`,
        components: [manageRow],
        allowedMentions: { parse: [] }
      });
      return;
    }

    if (msgLower === '-delete') {
      cancelWaitAlert(message.channel.id);
      await message.reply('📄 جاري حفظ سجل التذكرة وإرساله لـ `ticket-log` وحذف الروم...');
      await sendTicketTranscript(message.channel, message.author);
      setTimeout(() => message.channel.delete().catch(() => {}), 2500);
      return;
    }
  }

  // 5) خارج التذاكر -> يراقب ويتعلم بصمت فقط
  if (!isTicketChannel) {
    recordUserStyle(message.author, message.content);
    return;
  }

  // بدء مؤقت الدقيقتين للتكت لو ما بدأ بعد (حتى لو البوت يسولف معاه)
  scheduleWaitAlert(message.guild, message.channel, message.author);

  // 6) داخل التكت: استدعاء الإدارة في روم الإدارة ومنشن رتبة الستاف عند الطلب
  if (
    msgLower.includes('ابي اداري') ||
    msgLower.includes('أبي إداري') ||
    msgLower.includes('ابي الاداره') ||
    msgLower.includes('ابي الإدارة') ||
    msgLower.includes('نادي الاداره') ||
    msgLower.includes('استدعاء') ||
    msgLower.includes('منشن الاداره') ||
    msgLower.includes('منشن ستاف') ||
    msgLower === 'ستاف' ||
    msgLower === 'staff'
  ) {
    cancelWaitAlert(message.channel.id);
    ticketNotifiedSet.add(message.channel.id);
    await notifyStaff(message.guild, message.channel, message.author, contentTrim.slice(0, 150));
    await message.reply({
      content: 'أبشر، أرسلت للإدارة ومنشنت الستاف في رومهم الحين.',
      allowedMentions: { parse: [], repliedUser: false }
    });
    return;
  }

  // رد فوري ذكي لو كتب أحد يبي شكوى أو تقديم على الإدارة
  if (
    msgLower === 'شكوى' ||
    msgLower.includes('ابي اشتكي') ||
    msgLower.includes('أبي أشتكي') ||
    msgLower.includes('بشتكي') ||
    msgLower.includes('شكوى على')
  ) {
    await message.reply({
      content: `أبشر، عبّ هذا النموذج:\n\n${config.complaintTemplate || DEFAULT_COMPLAINT_TEMPLATE}`,
      allowedMentions: { parse: [], repliedUser: false }
    });
    await notifyStaff(message.guild, message.channel, message.author, 'شكوى جديدة في التذكرة');
    return;
  }

  if (
    msgLower.includes('تقديم اداره') ||
    msgLower.includes('تقديم إدارة') ||
    msgLower.includes('ابي اقدم') ||
    msgLower.includes('أبي أقدم') ||
    msgLower.includes('اصير اداري') ||
    msgLower.includes('أصير إداري')
  ) {
    await message.reply({
      content: `حياك الله، عبّ هذا النموذج والإدارة بتراجع طلبك:\n\n${config.staffAppTemplate || DEFAULT_STAFF_APP_TEMPLATE}`,
      allowedMentions: { parse: [], repliedUser: false }
    });
    await notifyStaff(message.guild, message.channel, message.author, 'تقديم على الإدارة');
    return;
  }

  // ردود تلقائية مخصصة من الموقع
  if (config.autoReplies && config.autoReplies[msgLower]) {
    await message.reply({
      content: config.autoReplies[msgLower],
      allowedMentions: { parse: [], repliedUser: false }
    });
    return;
  }

  // يتعلم من ردود الإدارة بصمت إذا كان فيه شخصين في التكت
  if (isAdmin) {
    try {
      const recent = await message.channel.messages.fetch({ limit: 5 });
      const lastUserMsg = recent.find(m => !m.author.bot && m.author.id !== message.author.id);
      if (lastUserMsg && lastUserMsg.content && message.content.length > 3) {
        const memory = loadMemory();
        memory.push({
          q: lastUserMsg.content.slice(0, 150),
          a: message.content.slice(0, 250)
        });
        saveMemory(memory);
      }
    } catch (e) {
      console.error('Memory save error:', e);
    }
  }

  // إذا كان الـ AI مطفي من الموقع الخاص فيك
  if (!config.aiEnabled) return;

  // 7) ذكاء اصطناعي طبيعي — يرد على قد السؤال ويسولف بدون كلام دعم فني، ويسكت لو دخل شخص ثاني
  try {
    const fetchedMessages = await message.channel.messages.fetch({ limit: 8 });
    const humanMessages = Array.from(fetchedMessages.values()).filter(m => !m.author.bot);

    // إذا دخل شخص ثاني وتدخل في المحادثة -> يسكت فوراً ويلغي تنبيه الانتظار
    const uniqueHumans = new Set(humanMessages.map(m => m.author.id));
    if (uniqueHumans.size >= 2) {
      cancelWaitAlert(message.channel.id);
      return;
    }

    recordUserStyle(message.author, message.content);
    await message.channel.sendTyping();

    const historyMessages = Array.from(fetchedMessages.values())
      .reverse()
      .filter(m => m.content && m.content.trim().length > 0)
      .map(m => ({
        role: m.author.bot ? 'assistant' : 'user',
        content: m.content
      }));

    const memory = loadMemory();
    const learnedText = memory.length > 0
      ? `\n\nأمثلة من ردود إدارة doha السابقة:\n` +
        memory.slice(-8).map(item => `العضو: ${item.q}\nرد الإدارة: ${item.a}`).join('\n---\n')
      : '';

    const defaultHumanPrompt = `انت شخص حقيقي تسولف في ديسكورد بسيرفر الدوحة (doha).
قواعدك اللي ما تكسرها أبداً:
- رد على قد السؤال والرسالة بالضبط. سطر واحد أو كلمتين بالكثير.
- خذ واعط في السالفة طبيعي بلهجة قطرية/خليجية عادية.
- ممنوع نهائياً تكتب كلام روبوت أو خدمة عملاء مثل: "كيف أقدر أساعدك"، "أنا هنا للمساعدة"، "راح أساعدك"، "قول لي تفاصيل أكثر"، "تابع الخطوات".
- لو ما فهمت كلمة عامية أو اختصار، قول ببساطة "وش تقصد؟" أو "ما فهمتك عدل"، لا تألف من راسك!
- ممنوع توافق على قبول أي أحد في الإدارة من راسك، الإدارة هي اللي تقرر.
- ممنوع أي منشن وممنوع تعترف إنك بوت.`;

    const fullSystemPrompt = `${config.aiSystemPrompt || defaultHumanPrompt}${learnedText}`;

    const replyText = await askAI(fullSystemPrompt, historyMessages, 120, 0.75);
    const cleanReply = (replyText || '').replace(/\[NEED_ADMIN\]/g, '').trim();

    if (!cleanReply) {
      console.error('⚠️ Groq returned empty reply');
      return;
    }

    await message.reply({
      content: cleanReply,
      allowedMentions: { parse: [], repliedUser: false }
    });
  } catch (error) {
    console.error('AI Error details:', error.message || error);
  }
});

// التعامل مع أزرار التذاكر (فتح / قفل / إعادة فتح / حذف مع إرسال سجل)
client.on('interactionCreate', async (interaction) => {
  if (!interaction.isButton()) return;
  const config = loadConfig();
  const staffRoleId = config.adminRoleId || DEFAULT_STAFF_ROLE_ID;

  if (interaction.customId === 'open_ticket') {
    await interaction.deferReply({ ephemeral: true });
    const channelName = `ticket-${interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
    const existing = interaction.guild.channels.cache.find(c => c.name === channelName);
    if (existing) {
      return interaction.editReply(`عندك تذكرة مفتوحة بالفعل: ${existing}`);
    }

    try {
      const overwrites = [
        { id: interaction.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] },
        { id: staffRoleId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] }
      ];

      const ticketChannel = await interaction.guild.channels.create({
        name: channelName,
        type: ChannelType.GuildText,
        parent: config.ticketCategoryId || null,
        permissionOverwrites: overwrites
      });

      const closeRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('close_ticket')
          .setLabel('قفل التذكرة')
          .setStyle(ButtonStyle.Secondary)
      );

      await ticketChannel.send({
        content: `حياك الله ${interaction.user.username} في تذاكر سيرفر doha، اكتب اللي في خاطرك.`,
        components: [closeRow],
        allowedMentions: { parse: [], repliedUser: false }
      });

      // تشغيل مؤقت الدقيقتين تلقائياً من أول ما ينفتح التكت
      scheduleWaitAlert(interaction.guild, ticketChannel, interaction.user);

      await interaction.editReply(`تم فتح تذكرتك بنجاح: ${ticketChannel}`);
    } catch (err) {
      console.error(err);
      await interaction.editReply('صار خطأ أثناء فتح التذكرة، تأكد من صلاحيات البوت.');
    }
  }

  if (interaction.customId === 'close_ticket') {
    cancelWaitAlert(interaction.channel.id);
    const overwrites = interaction.channel.permissionOverwrites.cache;
    for (const [id] of overwrites) {
      if (id !== interaction.guild.id && id !== staffRoleId && id !== client.user.id) {
        await interaction.channel.permissionOverwrites.edit(id, { ViewChannel: false, SendMessages: false }).catch(() => {});
      }
    }

    const manageRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('reopen_ticket').setLabel('فتح التذكرة').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('delete_ticket').setLabel('حذف التذكرة نهائياً').setStyle(ButtonStyle.Danger)
    );

    await interaction.reply({
      content: `🔒 تم قفل التذكرة عن الجميع (باستثناء الإدارة) بواسطة ${interaction.user.tag}.`,
      components: [manageRow]
    });
  }

  if (interaction.customId === 'reopen_ticket') {
    const overwrites = interaction.channel.permissionOverwrites.cache;
    for (const [id] of overwrites) {
      if (id !== interaction.guild.id && id !== staffRoleId && id !== client.user.id) {
        await interaction.channel.permissionOverwrites.edit(id, { ViewChannel: true, SendMessages: true }).catch(() => {});
      }
    }
    await interaction.reply(`🔓 تمت إعادة فتح التذكرة بواسطة ${interaction.user.tag}.`);
  }

  if (interaction.customId === 'delete_ticket') {
    cancelWaitAlert(interaction.channel.id);
    await interaction.reply('📄 جاري حفظ سجل التذكرة بالكامل وإرساله لـ `ticket-log`، وبعدها بيتم الحذف...');
    await sendTicketTranscript(interaction.channel, interaction.user);
    setTimeout(() => {
      interaction.channel.delete().catch(() => {});
    }, 2500);
  }
});

// ================= الموقع ولوحة التحكم الخاصة فيك فقط =================
const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// فحص بسيط لـ UptimeRobot (ما يحتاج باسورد)
app.get('/ping', (req, res) => res.send('doha bot is alive!'));

// حماية لوحة التحكم بكلمة سر (Basic Auth)
function requireOwnerAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Basic ')) {
    res.setHeader('WWW-Authenticate', 'Basic realm="Doha Bot Private Dashboard"');
    return res.status(401).send('اللوحة خاصة بالمالك فقط — يرجى إدخال كلمة السر.');
  }
  const decoded = Buffer.from(authHeader.slice(6), 'base64').toString('utf8');
  const [, pass] = decoded.split(':');
  if (pass !== DASHBOARD_PASSWORD) {
    res.setHeader('WWW-Authenticate', 'Basic realm="Doha Bot Private Dashboard"');
    return res.status(401).send('كلمة السر غير صحيحة!');
  }
  next();
}

app.get('/', requireOwnerAuth, (req, res) => {
  const config = loadConfig();
  const autoRepliesText = Object.entries(config.autoReplies || {})
    .map(([k, v]) => `${k} = ${v}`)
    .join('\n');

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
        .btn-green { background: #23a559; }
        .btn-green:hover { background: #1a8245; }
        .note { font-size: 12px; color: #949ba4; margin-top: 4px; display: block; }
      </style>
    </head>
    <body>
      <div class="card">
        <h2>لوحة التحكم الخاصة — بوت سيرفر doha</h2>
        <span class="note">محمية بكلمة سر • أي تعديل تحفظه يشتغل فوراً في السيرفر بدون إعادة تشغيل</span>
      </div>

      <form method="POST" action="/save">
        <div class="card">
          <h3>التحكم السريع</h3>
          <label class="check">
            <input type="checkbox" name="aiEnabled" ${config.aiEnabled ? 'checked' : ''}>
            تفعيل الذكاء الاصطناعي في التكتات
          </label>
          <label class="check">
            <input type="checkbox" name="waitAlertEnabled" ${config.waitAlertEnabled ? 'checked' : ''}>
            تفعيل تنبيه قائمة الانتظار التلقائي (منشن الستاف)
          </label>
          <label>مدة الانتظار قبل منشن الستاف (بالدقائق):</label>
          <input type="number" name="waitAlertMinutes" min="1" max="60" value="${config.waitAlertMinutes || 2}">
        </div>

        <div class="card">
          <h3>الآيديات الأساسية</h3>
          <div class="row">
            <div class="col">
              <label>آيدي روم الإدارة (Staff Channel ID):</label>
              <input type="text" name="staffChannelId" value="${config.staffChannelId || DEFAULT_STAFF_CHANNEL_ID}">
            </div>
            <div class="col">
              <label>آيدي رتبة الستاف (Staff Role ID):</label>
              <input type="text" name="adminRoleId" value="${config.adminRoleId || DEFAULT_STAFF_ROLE_ID}">
            </div>
          </div>
          <label>آيدي الكاتيجوري للتذاكر (Category ID - اختياري):</label>
          <input type="text" name="ticketCategoryId" value="${config.ticketCategoryId || ''}">
        </div>

        <div class="card">
          <h3>نصوص الأوامر والنماذج</h3>
          <label>رسالة البارتنر (-pr):</label>
          <textarea name="partnerText" rows="5">${config.partnerText || DEFAULT_PARTNER_TEXT}</textarea>
          <label>نموذج الشكوى (-ow):</label>
          <textarea name="complaintTemplate" rows="5">${config.complaintTemplate || DEFAULT_COMPLAINT_TEMPLATE}</textarea>
          <label>نموذج تقديم الإدارة (-st):</label>
          <textarea name="staffAppTemplate" rows="5">${config.staffAppTemplate || DEFAULT_STAFF_APP_TEMPLATE}</textarea>
        </div>

        <div class="card">
          <h3>الذكاء الاصطناعي والردود التلقائية</h3>
          <label>تعليمات الـ AI (خلها فاضية للبرومبت البشري القطري المدمج):</label>
          <textarea name="aiSystemPrompt" rows="4">${config.aiSystemPrompt || ''}</textarea>
          <label>الردود التلقائية (كل سطر: الكلمة = الرد):</label>
          <textarea name="autoReplies" rows="5">${autoRepliesText}</textarea>
          <span class="note">مثال: السلام = وعليكم السلام حياك الله</span>
        </div>

        <button type="submit">💾 حفظ جميع التعديلات فوراً</button>
      </form>

      <div class="card" style="margin-top: 18px;">
        <h3>إجراءات سريعة</h3>
        <form method="POST" action="/run-report">
          <button type="submit" class="btn-green">📊 إرسال التقرير اليومي الآن على الخاص</button>
        </form>
      </div>
    </body>
    </html>
  `);
});

app.post('/save', requireOwnerAuth, (req, res) => {
  const newAutoReplies = {};
  const lines = (req.body.autoReplies || '').split('\n');
  for (const line of lines) {
    const [key, ...valParts] = line.split('=');
    if (key && valParts.length > 0) {
      newAutoReplies[key.trim().toLowerCase()] = valParts.join('=').trim();
    }
  }
  saveConfig({
    aiEnabled: req.body.aiEnabled === 'on',
    waitAlertEnabled: req.body.waitAlertEnabled === 'on',
    waitAlertMinutes: Math.max(1, parseInt(req.body.waitAlertMinutes, 10) || 2),
    staffChannelId: (req.body.staffChannelId || DEFAULT_STAFF_CHANNEL_ID).trim(),
    adminRoleId: (req.body.adminRoleId || DEFAULT_STAFF_ROLE_ID).trim(),
    ticketCategoryId: (req.body.ticketCategoryId || '').trim(),
    partnerText: (req.body.partnerText || '').trim() || DEFAULT_PARTNER_TEXT,
    complaintTemplate: (req.body.complaintTemplate || '').trim() || DEFAULT_COMPLAINT_TEMPLATE,
    staffAppTemplate: (req.body.staffAppTemplate || '').trim() || DEFAULT_STAFF_APP_TEMPLATE,
    aiSystemPrompt: (req.body.aiSystemPrompt || '').trim(),
    autoReplies: newAutoReplies
  });
  res.send('<script>alert("تم حفظ جميع التعديلات بنجاح!"); window.location="/";</script>');
});

app.post('/run-report', requireOwnerAuth, async (req, res) => {
  sendDailySummaryReport(true);
  res.send('<script>alert("جاري إرسال التقرير اليومي لك على الخاص!"); window.location="/";</script>');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🌐 لوحة تحكم doha الخاصة شغالة على البورت ${PORT}`));

const token = process.env.DISCORD_TOKEN || process.env.TOKEN;
if (!token) {
  console.error('❌ خطأ: التوكن غير موجود في Environment Variables!');
} else {
  client.login(token)
    .then(() => console.log('✅ ONLINE! البوت الفخم اشتغل تمام'))
    .catch(err => console.error('❌ ERROR في تسجيل الدخول:', err));
}
