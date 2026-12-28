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

// ملفات الإعدادات والذاكرة
const configPath = path.join(__dirname, 'config.json');
const memoryPath = path.join(__dirname, 'memory.json');
const usersMemoryPath = path.join(__dirname, 'users_memory.json');
const dailyQueuePath = path.join(__dirname, 'daily_queue.json');

let availableModelsCache = [];
let exhaustedModels = new Set();
let lastReportDate = '';

// النصوص الثابتة للأوامر
const DEFAULT_PARTNER_TEXT = `**                              [  𝐃𝐨𝐡𝐚  ](https://discord.gg/doh) **        

-# _ _      ⠀ ⠀ . ⠀   fragrant .      diffuse.
  
_ _ ⠀ ⠀⁀➴   luxurious 
.𖥔 ݁ ˖ ✦ ‧₊˚ ⋅      .𖥔 ݁ ˖ ✦‧₊˚‧₊˚ ⋅    .𖥔 ݁  ✦ ‧₊˚ ⋅
                             ⁀➴  elegant 
⠀ִֶָ. ..𓂃 ࣪ ִֶָ🪽་༘࿐..𓂃࿐⠀ִֶָ. ..𓂃 ࣪ ִֶָ🪽་༘𓂃                                                                             
                              visit us  


||@everyone ||`;

const COMPLAINT_TEMPLATE = `شكوى 

منشن الشخص :

سبب الشكوى : 

هل يوجد دليل ؟ :`;

const STAFF_APP_TEMPLATE = `نموذج تقديم على الاداره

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

function loadConfig() {
  return loadJSON(configPath, {
    ticketCategoryId: '',
    adminRoleId: '',
    partnerText: DEFAULT_PARTNER_TEXT,
    aiSystemPrompt: '',
    autoReplies: {}
  });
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

// تسجيل نشاط العضو وأسلوبه بصمت من جميع الرومات (يسجل حتى لو حرف واحد أو إيموجي)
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

// جلب قائمة الموديلات المتاحة في Groq مرتبة بالأفضلية (llama أولاً ثم الباقي ثم qwen آخر شي)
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
      if (id.includes('llama') && id.includes('8b')) return 2;
      if (id.includes('llama')) return 3;
      if (id.includes('mixtral') || id.includes('gemma')) return 4;
      if (id.includes('qwen')) return 5;
      return 6;
    };
    return score(a) - score(b);
  });

  availableModelsCache = ids;
  console.log(`⚡ الموديلات الجاهزة: ${availableModelsCache.join(', ')}`);
  return availableModelsCache;
}

// دالة استدعاء Groq API مع التبديل التلقائي لو خلص حد موديل (429)
async function askAI(systemPrompt, historyMessages, maxTokens = 450, temperature = 0.72) {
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
  const isAdmin = isOwner || (config.adminRoleId && message.member.roles.cache.has(config.adminRoleId)) || message.member.permissions.has(PermissionFlagsBits.Administrator);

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
    // -pr بارتنر
    if (msgLower === '-pr') {
      const partnerMsg = config.partnerText || DEFAULT_PARTNER_TEXT;
      await message.channel.send({
        content: partnerMsg,
        allowedMentions: { parse: ['everyone'] }
      });
      return;
    }

    // -ow شكوى
    if (msgLower === '-ow') {
      await message.channel.send({
        content: COMPLAINT_TEMPLATE,
        allowedMentions: { parse: [] }
      });
      return;
    }

    // -st تقديم اداره
    if (msgLower === '-st') {
      await message.channel.send({
        content: STAFF_APP_TEMPLATE,
        allowedMentions: { parse: [] }
      });
      return;
    }

    // -ad <ID> إضافة شخص للتكت مع رياكشن ✅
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

  const isTicketChannel = message.channel.name && message.channel.name.startsWith('ticket-');

  // 4) أوامر قفل وحذف التكت (للإدارة داخل التكت)
  if (isTicketChannel && isAdmin) {
    if (msgLower === '-close') {
      const overwrites = message.channel.permissionOverwrites.cache;
      for (const [id] of overwrites) {
        if (id !== message.guild.id && id !== config.adminRoleId && id !== client.user.id) {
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

  // 6) داخل رومات التذاكر: ردود تلقائية جاهزة
  if (config.autoReplies && config.autoReplies[msgLower]) {
    await message.reply({
      content: config.autoReplies[msgLower],
      allowedMentions: { parse: [], repliedUser: false }
    });
    return;
  }

  // إذا اللي كتب إداري: يسكت البوت ويتعلم من أسلوب رده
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
    return;
  }

  // 7) ذكاء اصطناعي بشري طبيعي 100% — يرد من أول رسالة ويسكت فوراً لو دخل شخص ثاني
  try {
    const fetchedMessages = await message.channel.messages.fetch({ limit: 8 });
    const humanMessages = Array.from(fetchedMessages.values()).filter(m => !m.author.bot);

    // إذا دخل شخص ثاني أو إداري وتدخل في المحادثة -> يسكت فوراً
    const uniqueHumans = new Set(humanMessages.map(m => m.author.id));
    if (uniqueHumans.size >= 2) return;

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
      ? `\n\nأمثلة من ردود إدارة سيرفر doha في تكتات سابقة (قلّد أسلوبهم وطريقتهم في الحل والتعامل):\n` +
        memory.slice(-10).map(item => `العضو: ${item.q}\nرد الإدارة: ${item.a}`).join('\n---\n')
      : '';

    const usersMem = loadUsersMemory();
    const userSamples = usersMem[message.author.id] || [];
    const userStyleText = userSamples.length > 0
      ? `\n\nملاحظات صامتة من رسائل هذا العضو السابقة (افهم أسلوبه بدون ما تقول إنك تراقبه):\n- ${userSamples.slice(-6).join('\n- ')}`
      : '';

    const basePrompt = config.aiSystemPrompt || `انت واحد من طاقم سيرفر الدوحة (doha) — إنسان حقيقي وخبير في كل شي، مو بوت ولا ذكاء اصطناعي!
أسلوبك وقواعدك:
1. تكلم بلهجة قطرية/خليجية طبيعية وعفوية تماماً كأنك تسولف مع خويك في الديسكورد. ممنوع الكلام الرسمي أو المقدمات الطويلة مثل "أهلاً بك، كيف يمكنني مساعدتك اليوم؟".
2. خذ واعط مع العضو طبيعي بحدود المعقول والأدب، وافهمه وحل مشكلته من أول رسالة.
3. لو أحد سألك عن سيرفر الدوحة أو قارنه بغيره، عزّز له بقوة وثقة ("أكيد بدون نقاش! الدوحة غير").
4. لو العضو قال يبي **يقدم على الإدارة**: رحّب فيه وأرسل له نموذج التقديم بالضبط:
${STAFF_APP_TEMPLATE}
ومهم جداً: **لا توافق على قبول أي أحد في الإدارة أبداً!** دايماً قوله إنك استلمت طلبه وإن الإدارة هي اللي تراجع وتقرر القبول.
5. لو عنده شكوى، اسمع منه السالفة كاملة (منو، وش صار، وإذا عنده دليل) أو عطه نموذج الشكوى عشان يكون كل شي جاهز للإدارة.
6. لو قالك "صبر" أو "دقيقة" رد بكلمة وحدة مثل "أبشر" أو "تمام".
7. ممنوع أي منشن، وممنوع تعترف إنك بوت أو تكرر جمل جاهزة.`;

    const fullSystemPrompt = `${basePrompt}${learnedText}${userStyleText}`;

    const replyText = await askAI(fullSystemPrompt, historyMessages, 450, 0.72);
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
        { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] }
      ];
      if (config.adminRoleId) {
        overwrites.push({
          id: config.adminRoleId,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory]
        });
      }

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
        content: `حياك الله ${interaction.user.username} في تذاكر سيرفر doha، اكتب اللي في خاطرك وبنضبطك.`,
        components: [closeRow],
        allowedMentions: { parse: [], repliedUser: false }
      });

      await interaction.editReply(`تم فتح تذكرتك بنجاح: ${ticketChannel}`);
    } catch (err) {
      console.error(err);
      await interaction.editReply('صار خطأ أثناء فتح التذكرة، تأكد من صلاحيات البوت.');
    }
  }

  // قفل التذكرة عن العضو فقط (بدون حذف)
  if (interaction.customId === 'close_ticket') {
    const overwrites = interaction.channel.permissionOverwrites.cache;
    for (const [id] of overwrites) {
      if (id !== interaction.guild.id && id !== config.adminRoleId && id !== client.user.id) {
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

  // إعادة فتح التذكرة
  if (interaction.customId === 'reopen_ticket') {
    const overwrites = interaction.channel.permissionOverwrites.cache;
    for (const [id] of overwrites) {
      if (id !== interaction.guild.id && id !== config.adminRoleId && id !== client.user.id) {
        await interaction.channel.permissionOverwrites.edit(id, { ViewChannel: true, SendMessages: true }).catch(() => {});
      }
    }
    await interaction.reply(`🔓 تمت إعادة فتح التذكرة بواسطة ${interaction.user.tag}.`);
  }

  // حذف التذكرة نهائياً مع حفظ وإرسال السجل في ticket-log
  if (interaction.customId === 'delete_ticket') {
    await interaction.reply('📄 جاري حفظ سجل التذكرة بالكامل وإرساله لـ `ticket-log`، وبعدها بيتم الحذف...');
    await sendTicketTranscript(interaction.channel, interaction.user);
    setTimeout(() => {
      interaction.channel.delete().catch(() => {});
    }, 2500);
  }
});

// ================= لوحة التحكم (Express Dashboard) =================
const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

app.get('/ping', (req, res) => res.send('doha bot is alive!'));

app.get('/', (req, res) => {
  const config = loadConfig();
  const autoRepliesText = Object.entries(config.autoReplies || {})
    .map(([k, v]) => `${k} = ${v}`)
    .join('\n');

  res.send(`
    <!DOCTYPE html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="UTF-8">
      <title>لوحة تحكم بوت doha</title>
      <style>
        body { font-family: Arial, sans-serif; background: #1e1f22; color: #fff; padding: 20px; max-width: 700px; margin: auto; }
        h2 { color: #5865f2; }
        label { display: block; margin-top: 15px; font-weight: bold; }
        input, textarea { width: 100%; padding: 10px; margin-top: 5px; background: #2b2d31; color: #fff; border: 1px solid #4e5058; border-radius: 5px; box-sizing: border-box; }
        button { margin-top: 20px; padding: 12px 25px; background: #5865f2; color: #fff; border: none; border-radius: 5px; cursor: pointer; font-size: 16px; }
        button:hover { background: #4752c4; }
        .note { font-size: 12px; color: #b5bac1; }
      </style>
    </head>
    <body>
      <h2>لوحة تحكم بوت التذاكر والذكاء الاصطناعي - سيرفر doha</h2>
      <form method="POST" action="/save">
        <label>آيدي رول الإدارة (Admin Role ID):</label>
        <input type="text" name="adminRoleId" value="${config.adminRoleId || ''}" placeholder="مثال: 123456789012345678">
        <label>آيدي الكاتيجوري للتذاكر (Category ID):</label>
        <input type="text" name="ticketCategoryId" value="${config.ticketCategoryId || ''}" placeholder="اختياري">
        <label>رسالة البارتنر (-pr):</label>
        <textarea name="partnerText" rows="6">${config.partnerText || DEFAULT_PARTNER_TEXT}</textarea>
        <label>تعليمات الذكاء الاصطناعي (خلها فاضية لاستخدام التعليمات البشرية الطبيعية المدمجة):</label>
        <textarea name="aiSystemPrompt" rows="5">${config.aiSystemPrompt || ''}</textarea>
        <label>الردود التلقائية (كل سطر: الكلمة = الرد):</label>
        <textarea name="autoReplies" rows="6">${autoRepliesText}</textarea>
        <span class="note">مثال: السلام = وعليكم السلام حياك الله</span>
        <br>
        <button type="submit">حفظ التعديلات فوراً</button>
      </form>
    </body>
    </html>
  `);
});

app.post('/save', (req, res) => {
  const newAutoReplies = {};
  const lines = (req.body.autoReplies || '').split('\n');
  for (const line of lines) {
    const [key, ...valParts] = line.split('=');
    if (key && valParts.length > 0) {
      newAutoReplies[key.trim().toLowerCase()] = valParts.join('=').trim();
    }
  }
  saveConfig({
    adminRoleId: (req.body.adminRoleId || '').trim(),
    ticketCategoryId: (req.body.ticketCategoryId || '').trim(),
    partnerText: (req.body.partnerText || '').trim() || DEFAULT_PARTNER_TEXT,
    aiSystemPrompt: (req.body.aiSystemPrompt || '').trim(),
    autoReplies: newAutoReplies
  });
  res.send('<script>alert("تم حفظ التعديلات بنجاح!"); window.location="/";</script>');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🌐 لوحة تحكم doha شغالة على البورت ${PORT}`));

const token = process.env.DISCORD_TOKEN || process.env.TOKEN;
if (!token) {
  console.error('❌ خطأ: التوكن غير موجود في Environment Variables!');
} else {
  client.login(token)
    .then(() => console.log('✅ ONLINE! البوت الفخم اشتغل تمام'))
    .catch(err => console.error('❌ ERROR في تسجيل الدخول:', err));
}
