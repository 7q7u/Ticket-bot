const express = require('express');
const {
  Client,
  GatewayIntentBits,
  Partials,
  EmbedBuilder,
  AttachmentBuilder,
  PermissionsBitField
} = require('discord.js');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 10000;

const CONFIG = {
  adminRoomId: '1586054550601732290',
  staffRoleId: '1586054395408154727',
  partnerReviewRoomId: '1586054535460421712',
  partnerPublishRoomId: '1586054591181496534',
  ticketLogRoomName: 'ticket-log',
  dashboardPassword: process.env.DASHBOARD_PASSWORD || '',
  aiApiKey: process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY || ''
};

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.GuildMembers
  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction]
});

const imageCache = new Map();
const pendingPartners = new Map();
let lastDailyReportDate = '';

const stats = {
  ticketsHandled: 0,
  partnersSubmitted: 0,
  partnersApproved: 0,
  partnersRejected: 0,
  deletedImagesLogged: 0
};

function authDashboard(req, res, next) {
  if (!CONFIG.dashboardPassword) return next();
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Basic ')) {
    res.set('WWW-Authenticate', 'Basic realm="doha dashboard"');
    return res.status(401).send('401 Unauthorized');
  }
  const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
  const pass = decoded.split(':').slice(1).join(':');
  if (pass === CONFIG.dashboardPassword) return next();
  res.set('WWW-Authenticate', 'Basic realm="doha dashboard"');
  return res.status(401).send('401 Unauthorized');
}

app.get('/ping', (_req, res) => res.status(200).send('doha bot is alive!'));

app.get('/', authDashboard, (_req, res) => {
  res.json({
    status: client.isReady() ? 'online' : 'connecting',
    bot: client.user ? client.user.tag : null,
    cachedImages: imageCache.size,
    pendingPartners: pendingPartners.size,
    stats
  });
});

app.listen(PORT, () => {
  console.log(`🌐 لوحة تحكم doha شغالة على البورت ${PORT}`);
});

function detectTicketType(text) {
  if (text.includes('شكوى')) return 'شكوى';
  if (text.includes('بارتنر') || text.includes('partner')) return 'بارتنر';
  return 'سبورت';
}

function extractServerTitle(text) {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const firstLine = lines[0] || 'إعلان بارتنر';
  return firstLine.replace(/[*_`>#-]/g, '').trim().slice(0, 100) || 'إعلان بارتنر';
}

async function generateTicketReply(userMessage, ticketType) {
  const fallback = `تم استلام طلبك كـ **${ticketType}**. تبي شي ثاني؟`;
  if (!CONFIG.aiApiKey) return fallback;

  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${CONFIG.aiApiKey}`
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        temperature: 0.3,
        messages: [
          {
            role: 'system',
            content:
              'أنت مساعد سيرفر doha في ديسكورد. رد بلهجة قطرية مختصرة ومحترفة جداً وبدون استهبال. ساعد العضو في التكت ثم اختم دائماً بسؤال: تبي شي ثاني؟'
          },
          { role: 'user', content: `نوع التكت: ${ticketType}\nالرسالة: ${userMessage}` }
        ]
      })
    });
    if (!res.ok) return fallback;
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content?.trim();
    return content || fallback;
  } catch {
    return fallback;
  }
}

async function buildDailyReportEmbed() {
  return new EmbedBuilder()
    .setColor('#1f2937')
    .setTitle('📊 التقرير اليومي - doha')
    .addFields(
      { name: 'التذاكر المعالجة', value: `${stats.ticketsHandled}`, inline: true },
      { name: 'البارتنر المقدم', value: `${stats.partnersSubmitted}`, inline: true },
      { name: 'البارتنر المقبول', value: `${stats.partnersApproved}`, inline: true },
      { name: 'البارتنر المرفوض', value: `${stats.partnersRejected}`, inline: true },
      { name: 'الصور المحذوفة المراقبة', value: `${stats.deletedImagesLogged}`, inline: true }
    )
    .setTimestamp();
}

client.on('messageCreate', async (message) => {
  if (!message.guild || message.author.bot) return;

  // 1) تخزين الصور لحظة وصولها
  for (const att of message.attachments.values()) {
    const isImage =
      att.contentType?.startsWith('image/') ||
      /\.(png|jpe?g|webp|gif)$/i.test(att.name || '');

    if (isImage) {
      try {
        const res = await fetch(att.url);
        if (res.ok) {
          const buffer = Buffer.from(await res.arrayBuffer());
          imageCache.set(message.id, {
            buffer,
            name: att.name || 'image.png',
            authorTag: message.author.tag,
            authorId: message.author.id,
            channelId: message.channel.id
          });
          setTimeout(() => imageCache.delete(message.id), 1000 * 60 * 60 * 6);
        }
      } catch {}
    }
  }

  // 2) تقرير يومي يدوي للإدارة
  if (message.channel.id === CONFIG.adminRoomId && message.content.trim() === '!report') {
    const isStaff =
      message.member?.permissions.has(PermissionsBitField.Flags.Administrator) ||
      message.member?.roles.cache.has(CONFIG.staffRoleId);
    if (!isStaff) return;

    const embed = await buildDailyReportEmbed();
    await message.channel.send({ embeds: [embed] });
    return;
  }

  const channelName = message.channel.name || '';
  const isTicket = channelName.startsWith('ticket-');
  if (!isTicket) return;

  const content = message.content.trim();
  const normalized = content.toLowerCase();

  // 3) إغلاق التكت عند رد العضو بـ لا / مشكور
  if (/^(لا|مشكور|شكرا|شكراً|خلاص|يعطيك العافية)[.!]?$/i.test(normalized)) {
    const logChannel = message.guild.channels.cache.find(
      (c) => c.name === CONFIG.ticketLogRoomName
    );
    if (logChannel && logChannel.isTextBased()) {
      await logChannel
        .send(`📁 تم إغلاق تكت **${channelName}** بواسطة <@${message.author.id}>`)
        .catch(() => {});
    }
    await message.reply('تمام، يعطيك العافية. بنقفل التكت.').catch(() => {});
    setTimeout(() => message.channel.delete().catch(() => {}), 2500);
    return;
  }

  const ticketType = detectTicketType(content);

  // 4) سحب إعلان البارتنر وإرساله للمراجعة
  if (ticketType === 'بارتنر' && (content.includes('discord.gg/') || content.length > 25)) {
    const reviewChannel = message.guild.channels.cache.get(CONFIG.partnerReviewRoomId);
    if (reviewChannel && reviewChannel.isTextBased()) {
      stats.partnersSubmitted++;
      const serverTitle = extractServerTitle(content);

      const partnerEmbed = new EmbedBuilder()
        .setColor('#111827')
        .setTitle(serverTitle)
        .setDescription(content.slice(0, 3900))
        .addFields(
          { name: 'مقدم الطلب', value: `<@${message.author.id}>`, inline: true },
          { name: 'التكت', value: `<#${message.channel.id}>`, inline: true }
        )
        .setTimestamp();

      const reviewMsg = await reviewChannel.send({
        content: `<@&${CONFIG.staffRoleId}> مراجعة بارتنر جديد`,
        embeds: [partnerEmbed]
      });

      await reviewMsg.react('✅').catch(() => {});
      await reviewMsg.react('❌').catch(() => {});

      pendingPartners.set(reviewMsg.id, {
        embed: partnerEmbed,
        authorId: message.author.id,
        ticketChannelId: message.channel.id,
        reviewChannelId: reviewChannel.id,
        resolved: false
      });

      setTimeout(async () => {
        const pending = pendingPartners.get(reviewMsg.id);
        if (!pending || pending.resolved) return;
        await reviewChannel
          .send(`⏰ تذكير: إعلان البارتنر **${serverTitle}** بانتظار المراجعة <@&${CONFIG.staffRoleId}>`)
          .catch(() => {});
      }, 2 * 60 * 1000);

      await message.reply('تم إرسال إعلان البارتنر للمراجعة. تبي شي ثاني؟').catch(() => {});
      return;
    }
  }

  // 5) رد ذكي على التكت عند المنشن أو طلب المساعدة
  if (message.mentions.has(client.user)) {
    stats.ticketsHandled++;
    const replyText = await generateTicketReply(content, ticketType);
    await message.reply(replyText).catch(() => {});
  }
});

// مراقبة الصور المحذوفة وإرسالها للخاص كصورة كاملة داخل Embed
client.on('messageDelete', async (message) => {
  if (!message.guild || message.author?.bot) return;

  const cached = imageCache.get(message.id);
  if (!cached) return;

  imageCache.delete(message.id);
  stats.deletedImagesLogged++;

  const safeName = cached.name.replace(/[^a-zA-Z0-9._-]/g, '_') || 'image.png';
  const fileName = `deleted_${safeName}`;
  const attachment = new AttachmentBuilder(cached.buffer, { name: fileName });

  const embed = new EmbedBuilder()
    .setColor('#2b2d31')
    .setTitle('🖼️ صورة محذوفة')
    .addFields(
      { name: 'العضو', value: `${cached.authorTag} (${cached.authorId})`, inline: false },
      { name: 'الروم', value: `<#${cached.channelId}>`, inline: true },
      {
        name: 'الوقت',
        value: new Date().toLocaleString('en-QA', { timeZone: 'Asia/Qatar' }),
        inline: true
      }
    )
    .setImage(`attachment://${fileName}`)
    .setTimestamp();

  const recipientIds = new Set();
  if (message.guild.ownerId) recipientIds.add(message.guild.ownerId);

  try {
    const members = await message.guild.members.fetch();
    for (const member of members.values()) {
      if (
        !member.user.bot &&
        (member.permissions.has(PermissionsBitField.Flags.Administrator) ||
          member.roles.cache.has(CONFIG.staffRoleId))
      ) {
        recipientIds.add(member.id);
      }
    }
  } catch {}

  for (const userId of recipientIds) {
    const user = await client.users.fetch(userId).catch(() => null);
    if (user) {
      await user.send({ embeds: [embed], files: [attachment] }).catch(() => {});
    }
  }
});

// قبول أو رفض البارتنر بالرياكشن
client.on('messageReactionAdd', async (reaction, user) => {
  if (user.bot) return;
  if (reaction.partial) await reaction.fetch().catch(() => null);
  if (!reaction.message.guild) return;
  if (reaction.message.channel.id !== CONFIG.partnerReviewRoomId) return;

  const pending = pendingPartners.get(reaction.message.id);
  if (!pending || pending.resolved) return;

  const publishChannel = reaction.message.guild.channels.cache.get(CONFIG.partnerPublishRoomId);
  if (!publishChannel || !publishChannel.isTextBased()) return;

  if (reaction.emoji.name === '✅') {
    pending.resolved = true;
    pendingPartners.delete(reaction.message.id);
    stats.partnersApproved++;

    await publishChannel.send({ embeds: [pending.embed] }).catch(() => {});

    const ticketChannel = reaction.message.guild.channels.cache.get(pending.ticketChannelId);
    if (ticketChannel && ticketChannel.isTextBased()) {
      await ticketChannel
        .send(`<@${pending.authorId}> تم قبول إعلان البارتنر ونشره. تبي شي ثاني؟`)
        .catch(() => {});
    }
  } else if (reaction.emoji.name === '❌') {
    pending.resolved = true;
    pendingPartners.delete(reaction.message.id);
    stats.partnersRejected++;

    const ticketChannel = reaction.message.guild.channels.cache.get(pending.ticketChannelId);
    if (ticketChannel && ticketChannel.isTextBased()) {
      await ticketChannel
        .send(`<@${pending.authorId}> تم رفض إعلان البارتنر. تبي شي ثاني؟`)
        .catch(() => {});
    }
  }
});

// التقرير اليومي التلقائي 11:55 مساءً بتوقيت قطر
setInterval(async () => {
  if (!client.isReady()) return;

  const qatarNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Qatar' }));
  const dateKey = `${qatarNow.getFullYear()}-${qatarNow.getMonth() + 1}-${qatarNow.getDate()}`;

  if (qatarNow.getHours() === 23 && qatarNow.getMinutes() === 55 && lastDailyReportDate !== dateKey) {
    lastDailyReportDate = dateKey;
    const adminRoom = client.channels.cache.get(CONFIG.adminRoomId);
    if (adminRoom && adminRoom.isTextBased()) {
      const embed = await buildDailyReportEmbed();
      await adminRoom.send({ embeds: [embed] }).catch(() => {});
    }
  }
}, 30000);

client.once('clientReady', () => {
  console.log(`✅ بوت سيرفر doha شغال باسم: ${client.user.tag}`);
});

const token = process.env.DISCORD_TOKEN || process.env.TOKEN;
if (!token) {
  console.error('❌ التوكن غير موجود في متغيرات البيئة!');
} else {
  client.login(token).catch((err) => {
    console.error('❌ فشل تسجيل الدخول إلى ديسكورد:', err);
  });
}
