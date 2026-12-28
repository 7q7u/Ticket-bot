const {
  Client,
  GatewayIntentBits,
  ChannelType,
  PermissionFlagsBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle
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
let exhaustedModels = new Set(); // يحفظ الموديلات اللي خلّص حدها اليومي عشان يتخطاها
let lastReportDate = '';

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
  return loadJSON(configPath, { ticketCategoryId: '', adminRoleId: '', aiSystemPrompt: '', autoReplies: {} });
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

// تسجيل نشاط العضو وأسلوبه بصمت من جميع الرومات
function recordUserStyle(user, content) {
  if (!content || content.trim().length < 2) return;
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

// جلب قائمة كل الموديلات المتاحة في Groq مرتبة من الأذكى للأسرع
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

  // ترتيب الأولوية: llama-70b ثم llama-8b ثم الباقي ثم qwen آخر شي لأنه حده 100 رسالة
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
async function askAI(systemPrompt, historyMessages, maxTokens = 450, temperature = 0.65) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error('GROQ_API_KEY غير موجود في Environment Variables!');

  const allModels = await getAvailableModels(apiKey);
  const candidates = allModels.filter(m => !exhaustedModels.has(m));
  if (candidates.length === 0) {
    exhaustedModels.clear();
  }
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
          console.warn(`⚠️ الموديل ${model} خلّص حده (429)، جاري التحويل للموديل اللي بعده...`);
          exhaustedModels.add(model);
          setTimeout(() => exhaustedModels.delete(model), 15 * 60 * 1000); // يرجع يجربه بعد 15 دقيقة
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

// تقسيم الرسالة الطويلة إذا تعدت حد ديسكورد (2000 حرف)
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

// إرسال التقرير اليومي المجمع للمالك على الخاص باللهجة القطرية/الخليجية 100%
// إرسال التقرير اليومي على دفعات (5 أعضاء في كل رسالة) عشان ما ينقطع أبداً ويكتمل كل الأعضاء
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

      // استراحة بسيطة ثانية بين كل دفعة عشان ما يصير ضغط على ديسكورد أو Groq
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

  if (message.content === '!daily-report' && process.env.OWNER_ID && message.author.id === process.env.OWNER_ID) {
    await sendDailySummaryReport(true);
    return;
  }

  if (message.content === '!setup-tickets') {
    if (!message.member.permissions.has(PermissionFlagsBits.Administrator)) return;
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

  const isTicketChannel = message.channel.name && message.channel.name.startsWith('ticket-');

  if (!isTicketChannel) {
    recordUserStyle(message.author, message.content);
    return;
  }

  const msgLower = message.content.trim().toLowerCase();
  if (config.autoReplies && config.autoReplies[msgLower]) {
    await message.reply({
      content: config.autoReplies[msgLower],
      allowedMentions: { parse: [], repliedUser: false }
    });
    return;
  }

  const isAdmin = config.adminRoleId && message.member.roles.cache.has(config.adminRoleId);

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

  try {
    const fetchedMessages = await message.channel.messages.fetch({ limit: 5 });
    const uniqueHumans = new Set(
      fetchedMessages
        .filter(m => !m.author.bot)
        .map(m => m.author.id)
    );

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
      ? `\n\nأمثلة من ردود إدارة سيرفر doha في تكتات سابقة (اتبع نفس أسلوبهم وطريقتهم في الحل):\n` +
        memory.slice(-10).map(item => `العضو: ${item.q}\nرد الإدارة: ${item.a}`).join('\n---\n')
      : '';

    const usersMem = loadUsersMemory();
    const userSamples = usersMem[message.author.id] || [];
    const userStyleText = userSamples.length > 0
      ? `\n\nملاحظات صامتة من رسائل هذا العضو السابقة في السيرفر (افهم أسلوبه بدون ما تقول إنك تراقبه):\n- ${userSamples.slice(-6).join('\n- ')}`
      : '';

    const basePrompt = config.aiSystemPrompt || `انت خبير دعم فني وذكاء اصطناعي محترف في تذاكر سيرفر ديسكورد اسمه doha (سيرفر الدوحة).
مهمتك الأساسية إنك تساعد العضو فعلياً وتحل مشكلته بالكامل، وبنفس الوقت تكون فخور وتعزّز لسيرفر الدوحة بقوة!
القواعد الذهبية:
1. التعزيز لسيرفر الدوحة (doha): أي سؤال عن السيرفر أو مقارنته بغيره (مثل "هل سيرفر الدوحة أقوى سيرفر؟")، عزّز له بقوة وثقة وبلهجة قطرية/خليجية طبيعية (مثلاً: "أكيد بدون نقاش! سيرفر الدوحة غير، جوّه وأهله وإدارته ما تلقى مثلهم!").
2. افهم السياق كامل ولا تكرر أي سؤال أو جملة سألتها قبل أبداً. لو العضو قال "صبر" أو "لا تكتب" رد بكلمة خفيفة مثل "أبشر" أو "تمام" ولا تعيد كلام الدعم الفني.
3. رد بنفس لغة ولهجة العضو (خليجي/قطري طبيعي، أو إنجليزي لو كتب إنجليزي) ورد على قد الكلام اللي جاك بذكاء ووضوح.
4. لو العضو قال عنده مشكلة (في ديسكورد، صلاحيات، روم، بوت، بي سي، صوت، حساب، إلخ): لا تصرفه! اسأله عن التفاصيل المهمة أو عطّه الحل خطوة بخطوة وكمّل معاه لين تنحل المشكلة.
5. لو العضو قال "أبي أشتكي" أو عندي شكوى، اسمع منه التفاصيل أول: على منو الشكوى وش اللي صار وإذا عنده دليل، وخلّه يكتب كل شي عشان الإدارة لما تدخل تلقى الموضوع جاهز.
6. بدون أي منشن نهائياً، وممنوع ترد بجمل مكررة أو جاهزة.`;

    const fullSystemPrompt = `${basePrompt}${learnedText}${userStyleText}`;

    const replyText = await askAI(fullSystemPrompt, historyMessages, 450, 0.65);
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
          .setLabel('إغلاق التذكرة')
          .setStyle(ButtonStyle.Danger)
      );

      await ticketChannel.send({
        content: `حياك الله ${interaction.user.username} في تذاكر سيرفر doha، اكتب مشكلتك أو استفسارك وبساعدك فيه مباشرة.`,
        components: [closeRow],
        allowedMentions: { parse: [], repliedUser: false }
      });

      await interaction.editReply(`تم فتح تذكرتك بنجاح: ${ticketChannel}`);
    } catch (err) {
      console.error(err);
      await interaction.editReply('صار خطأ أثناء فتح التذكرة، تأكد من صلاحيات البوت.');
    }
  }

  if (interaction.customId === 'close_ticket') {
    await interaction.reply('جاري إغلاق التذكرة خلال 3 ثوانٍ...');
    setTimeout(() => {
      interaction.channel.delete().catch(() => {});
    }, 3000);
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
        <label>تعليمات الذكاء الاصطناعي (خلها فاضية لاستخدام التعليمات الفخمة المدمجة):</label>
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
