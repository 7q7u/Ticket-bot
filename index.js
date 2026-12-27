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

// ملفات الإعدادات وذاكرة التعلم
const configPath = path.join(__dirname, 'config.json');
const memoryPath = path.join(__dirname, 'memory.json');

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (err) {
    console.error('خطأ في قراءة config.json:', err);
    return { ticketCategoryId: '', adminRoleId: '', aiSystemPrompt: '', autoReplies: {} };
  }
}
function saveConfig(newConfig) {
  fs.writeFileSync(configPath, JSON.stringify(newConfig, null, 2), 'utf8');
}

function loadMemory() {
  try {
    if (!fs.existsSync(memoryPath)) return [];
    return JSON.parse(fs.readFileSync(memoryPath, 'utf8'));
  } catch {
    return [];
  }
}
function saveMemory(mem) {
  const trimmed = mem.slice(-20);
  fs.writeFileSync(memoryPath, JSON.stringify(trimmed, null, 2), 'utf8');
}

// دالة سريعة جداً ومجانية تستدعي Groq API وتختار أفضل موديل شغال تلقائياً
async function askAI(systemPrompt, historyMessages) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error('GROQ_API_KEY غير موجود في Environment Variables!');

  // جلب قائمة الموديلات المتاحة في حسابك تلقائياً
  const modelsRes = await fetch('https://api.groq.com/openai/v1/models', {
    headers: { 'Authorization': `Bearer ${apiKey}` }
  });
  if (!modelsRes.ok) {
    throw new Error(`فشل جلب الموديلات من Groq: ${modelsRes.status}`);
  }
  const modelsData = await modelsRes.json();
  const availableModels = (modelsData.data || [])
    .map(m => m.id)
    .filter(id => !id.includes('whisper') && !id.includes('tts') && !id.includes('guard'));

  // ترتيب الأفضل فالأقل
  const preferred = availableModels.find(id => id.includes('llama') && id.includes('70b'))
    || availableModels.find(id => id.includes('llama'))
    || availableModels.find(id => id.includes('mixtral') || id.includes('gemma') || id.includes('qwen'))
    || availableModels[0];

  if (!preferred) throw new Error('ما فيه أي موديل متاح في حساب Groq!');

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: preferred,
      messages: [
        { role: 'system', content: systemPrompt },
        ...historyMessages
      ],
      temperature: 0.7,
      max_tokens: 300
    })
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Groq Error ${response.status} (${preferred}): ${errText}`);
  }

  const data = await response.json();
  return data.choices?.[0]?.message?.content?.trim() || '';
}

// إعداد بوت ديسكورد
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

// حماية البوت من التوقف المفاجئ (Anti-Crash)
process.on('unhandledRejection', (reason) => console.error('Unhandled Rejection:', reason));
process.on('uncaughtException', (err) => console.error('Uncaught Exception:', err));

client.once('clientReady', () => {
  console.log(`✅ بوت سيرفر doha شغال وجاهز باسم: ${client.user.tag}`);
});

// التعامل مع الرسائل (إنشاء بانل التذاكر + الرد التلقائي + AI + التعلم من التكتات)
client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild) return;
  const config = loadConfig();

  // أمر إرسال زر فتح التذكرة (للإدارة فقط)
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

  // الرد التلقائي العادي
  const msgLower = message.content.trim().toLowerCase();
  if (config.autoReplies && config.autoReplies[msgLower]) {
    await message.reply({
      content: config.autoReplies[msgLower],
      allowedMentions: { parse: [], repliedUser: false }
    });
    return;
  }

  // داخل رومات التذاكر فقط
  if (message.channel.name && message.channel.name.startsWith('ticket-')) {
    const isAdmin = config.adminRoleId && message.member.roles.cache.has(config.adminRoleId);

    // إذا اللي كتب إداري: يسكت البوت ويتعلم من أسلوب رده على العضو
    if (isAdmin) {
      try {
        const recent = await message.channel.messages.fetch({ limit: 5 });
        const lastUserMsg = recent.find(m => !m.author.bot && m.author.id !== message.author.id);
        if (lastUserMsg && lastUserMsg.content && message.content.length > 3) {
          const memory = loadMemory();
          memory.push({
            q: lastUserMsg.content.slice(0, 120),
            a: message.content.slice(0, 200)
          });
          saveMemory(memory);
        }
      } catch (e) {
        console.error('Memory save error:', e);
      }
      return;
    }

    try {
      // سحب آخر 15 رسالة للتأكد كم شخص يتكلم في التكت
      const fetchedMessages = await message.channel.messages.fetch({ limit: 15 });
      const uniqueHumans = new Set(
        fetchedMessages
          .filter(m => !m.author.bot)
          .map(m => m.author.id)
      );

      // إذا فيه شخصين أو أكثر يتكلمون في التكت -> يسكت البوت تماماً
      if (uniqueHumans.size >= 2) return;

      await message.channel.sendTyping();

      // تحويل آخر 8 رسائل لسياق يفهمه الذكاء الاصطناعي
      const historyMessages = Array.from(fetchedMessages.values())
        .reverse()
        .slice(-8)
        .filter(m => m.content && m.content.trim().length > 0)
        .map(m => ({
          role: m.author.bot ? 'assistant' : 'user',
          content: m.content
        }));

      // تجهيز أمثلة التعلم من التكتات السابقة
      const memory = loadMemory();
      const learnedText = memory.length > 0
        ? `\n\nأمثلة من طريقة تعامل إدارة سيرفر doha في تكتات سابقة (تعلم منها نفس الأسلوب واللهجة):\n` +
          memory.slice(-10).map(item => `العضو: ${item.q}\nرد الإدارة: ${item.a}`).join('\n---\n')
        : '';

      const systemText = config.aiSystemPrompt || 'انت عضو من طاقم الدعم الفني في سيرفر ديسكورد عام اسمه doha. تكلم بشكل طبيعي وبسيط باللهجة الخليجية/القطرية الخفيفة كأنك إنسان حقيقي مو بوت. ردودك مختصرة ومباشرة وودية، بدون زخارف أو منشن. لا تكتب [NEED_ADMIN] إلا إذا الموضوع مستحيل ينحل بدون صلاحيات إدارة (مثل فك باند، شكوى رسمية، طلب شراكة).';

      const fullSystemPrompt = `${systemText}${learnedText}\n\nتعليمات حاسمة: رد مباشرة بدون أي منشن أو تنسيق أو علامات غريبة.`;

      const replyText = await askAI(fullSystemPrompt, historyMessages);

      if (!replyText || replyText.includes('[NEED_ADMIN]')) {
        await message.reply({
          content: 'المعذرة، هذا الموضوع يحتاج متابعة من الإدارة، بيفيدونك إن شاء الله.',
          allowedMentions: { parse: [], repliedUser: false }
        });
      } else {
        await message.reply({
          content: replyText,
          allowedMentions: { parse: [], repliedUser: false }
        });
      }
    } catch (error) {
      console.error('AI Error details:', error.message || error);
      await message.reply({
        content: 'هلا بك، لحظات وبيرد عليك الدعم الفني وبيفيدك إن شاء الله.',
        allowedMentions: { parse: [], repliedUser: false }
      });
    }
  }
});

// التعامل مع أزرار فتح وإغلاق التذاكر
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
        content: `حياك الله ${interaction.user.username} في تذاكر سيرفر doha، اكتب مشكلتك أو استفسارك هنا وبيرد عليك الدعم الذكي مباشرة.`,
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
        <label>تعليمات الذكاء الاصطناعي (شخصية البوت):</label>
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
    .then(() => console.log('✅ ONLINE! البوت اشتغل تمام'))
    .catch(err => console.error('❌ ERROR في تسجيل الدخول:', err));
}
