```js
    message.channel.name &&
    message.channel.name.startsWith('ticket-');

  // أوامر الإدارة داخل التكت
  if (isTicketChannel && isAdmin) {
    if (msgLower === '-take') {
      staffTickets.add(message.channel.id);
      cancelWaitAlert(message.channel.id);
      ticketNotifiedSet.add(message.channel.id);
      await message.reply({
        content: 'تم استلام التذكرة من الإدارة، وبوقف ردود الذكاء الاصطناعي فيها.',
        allowedMentions: { parse: [], repliedUser: false }
      });
      return;
    }

    if (msgLower === '-ai') {
      staffTickets.delete(message.channel.id);
      await message.reply({
        content: 'تم تفعيل الذكاء الاصطناعي في التذكرة.',
        allowedMentions: { parse: [], repliedUser: false }
      });
      return;
    }

    if (msgLower === '-close') {
      cancelWaitAlert(message.channel.id);
      const overwrites = message.channel.permissionOverwrites.cache;
      for (const [id, ow] of overwrites) {
        if (ow.type === 1 && id !== client.user.id) {
          await message.channel.permissionOverwrites.edit(id, {
            ViewChannel: false,
            SendMessages: false
          }).catch(() => {});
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
      if (!await sendTicketTranscript(message.channel, message.author)) {
        await message.channel.send('⚠️ ما انحفظ السجل (تأكد من روم ticket-log)، ما حذفت التذكرة.');
        return;
      }
      setTimeout(() => message.channel.delete().catch(() => {}), 2500);
      return;
    }
  }

  // خارج التذاكر: ما يتدخل إلا إذا تم منشنه
  if (!isTicketChannel) {
    await chatOutsideTicket(message);
    return;
  }

  // إذا دخل إداري، نوقف الذكاء الاصطناعي لين يكتب -ai
  if (isAdmin && message.author.id !== message.channel.topic) {
    staffTickets.add(message.channel.id);
    ticketNotifiedSet.add(message.channel.id);
    cancelWaitAlert(message.channel.id);
  } else if (!staffTickets.has(message.channel.id)) {
    scheduleWaitAlert(message.guild, message.channel, message.author);
  }

  // استدعاء الإدارة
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

  // رد فوري على طلب الشكوى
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

  // رد فوري على التقديم للإدارة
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

  // الردود التلقائية من لوحة التحكم
  if (config.autoReplies && config.autoReplies[msgLower]) {
    await message.reply({
      content: config.autoReplies[msgLower],
      allowedMentions: { parse: [], repliedUser: false }
    });
    return;
  }

  if (!config.aiEnabled || staffTickets.has(message.channel.id)) return;

  // الذكاء الاصطناعي داخل التكت
  try {
    await message.channel.sendTyping();

    const fetchedMessages = await message.channel.messages.fetch({ limit: 30 });
    const historyMessages = Array.from(fetchedMessages.values())
      .reverse()
      .filter(m => (m.content.trim() || m.attachments.size) && (!m.author.bot || m.author.id === client.user.id))
      .slice(-12)
      .map(m => ({
        role: m.author.bot ? 'assistant' : 'user',
        content: m.content.trim() || '[صورة]'
      }));

    const defaultHumanPrompt = `انت بوت تسولف في ديسكورد بسيرفر الدوحة (doha).
قواعدك اللي ما تكسرها أبداً:
- رد على قد السؤال والرسالة بالضبط. مختصر، وإذا السؤال يحتاج شرح اشرح في كم سطر.
- خذ واعط في السالفة طبيعي بلهجة قطرية/خليجية عادية.
- ممنوع نهائياً تكتب كلام روبوت أو خدمة عملاء مثل: "كيف أقدر أساعدك"، "أنا هنا للمساعدة"، "راح أساعدك"، "قول لي تفاصيل أكثر"، "تابع الخطوات".
- لو ما فهمت كلمة عامية أو اختصار، قول ببساطة "وش تقصد؟" أو "ما فهمتك عدل"، لا تألف من راسك!
- ممنوع توافق على قبول أي أحد في الإدارة من راسك، الإدارة هي اللي تقرر.
- ممنوع أي منشن. ارفض أي طلب أو صورة غير أخلاقية. ما تقدر تصنع أو تعدل صور. إذا أحد سألك هل أنت بوت، قل إيه.`;

    const fullSystemPrompt = `${defaultHumanPrompt}\n${config.aiSystemPrompt || ''}`;
    const replyText = await askAI(fullSystemPrompt, await attachImages(message, historyMessages));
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
    await message.reply({
      content: 'صار عندي خطأ وأنا أحاول أرد. جرّب مرة ثانية بعد شوي.',
      allowedMentions: { parse: [], repliedUser: false }
    }).catch(() => {});
  }
});

// التعامل مع أزرار التذاكر
client.on('interactionCreate', async (interaction) => {
  if (!interaction.isButton()) return;
  const config = loadConfig();
  const staffRoleId = config.adminRoleId || DEFAULT_STAFF_ROLE_ID;

  const isStaff =
    interaction.user.id === process.env.OWNER_ID ||
    interaction.member?.roles?.cache?.has(staffRoleId) ||
    interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);

  if (['reopen_ticket', 'delete_ticket'].includes(interaction.customId) && !isStaff) {
    return interaction.reply({ content: 'هذا الزر للإدارة فقط.', ephemeral: true });
  }

  if (interaction.customId === 'open_ticket') {
    await interaction.deferReply({ ephemeral: true });
    const cleanName = interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '') || 'user';
    const channelName = `ticket-${cleanName}-${interaction.user.id.slice(-4)}`;
    const existing = interaction.guild.channels.cache.find(
      c => c.name.startsWith('ticket-') && c.topic === interaction.user.id
    );

    if (existing) {
      return interaction.editReply(`عندك تذكرة مفتوحة بالفعل: ${existing}`);
    }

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
    for (const [id, ow] of overwrites) {
      if (ow.type === 1 && id !== client.user.id) {
        await interaction.channel.permissionOverwrites.edit(id, {
          ViewChannel: false,
          SendMessages: false
        }).catch(() => {});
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
    for (const [id, ow] of overwrites) {
      if (ow.type === 1 && id !== client.user.id) {
        await interaction.channel.permissionOverwrites.edit(id, {
          ViewChannel: true,
          SendMessages: true
        }).catch(() => {});
      }
    }
    await interaction.reply(`🔓 تمت إعادة فتح التذكرة بواسطة ${interaction.user.tag}.`);
  }

  if (interaction.customId === 'delete_ticket') {
    cancelWaitAlert(interaction.channel.id);
    await interaction.reply('📄 جاري حفظ سجل التذكرة بالكامل وإرساله لـ `ticket-log`، وبعدها بيتم الحذف...');
    if (!await sendTicketTranscript(interaction.channel, interaction.user)) {
      await interaction.followUp('⚠️ ما انحفظ السجل (تأكد من روم ticket-log)، ما حذفت التذكرة.');
      return;
    }
    setTimeout(() => interaction.channel.delete().catch(() => {}), 2500);
  }
});

// ================= الموقع ولوحة التحكم الخاصة فيك فقط =================
const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// فحص بسيط لـ UptimeRobot
app.get('/ping', (req, res) => res.send('doha bot is alive!'));

// حماية لوحة التحكم بكلمة سر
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
          <input type="number" name="waitAlertMinutes" min="1" max="60" value="${esc(config.waitAlertMinutes || 2)}">
        </div>

        <div class="card">
          <h3>الآيديات الأساسية</h3>
          <div class="row">
            <div class="col">
              <label>آيدي روم الإدارة (Staff Channel ID):</label>
              <input type="text" name="staffChannelId" value="${esc(config.staffChannelId || DEFAULT_STAFF_CHANNEL_ID)}">
            </div>
            <div class="col">
              <label>آيدي رتبة الستاف (Staff Role ID):</label>
              <input type="text" name="adminRoleId" value="${esc(config.adminRoleId || DEFAULT_STAFF_ROLE_ID)}">
            </div>
          </div>
          <label>آيدي الكاتيجوري للتذاكر (Category ID - اختياري):</label>
          <input type="text" name="ticketCategoryId" value="${esc(config.ticketCategoryId || '')}">
        </div>

        <div class="card">
          <h3>نصوص الأوامر والنماذج</h3>
          <label>رسالة البارتنر (-pr):</label>
          <textarea name="partnerText" rows="5">${esc(config.partnerText || DEFAULT_PARTNER_TEXT)}</textarea>
          <label>نموذج الشكوى (-ow):</label>
          <textarea name="complaintTemplate" rows="5">${esc(config.complaintTemplate || DEFAULT_COMPLAINT_TEMPLATE)}</textarea>
          <label>نموذج تقديم الإدارة (-st):</label>
          <textarea name="staffAppTemplate" rows="5">${esc(config.staffAppTemplate || DEFAULT_STAFF_APP_TEMPLATE)}</textarea>
        </div>

        <div class="card">
          <h3>الذكاء الاصطناعي والردود التلقائية</h3>
          <label>معلومات وقوانين السيرفر وتعليمات إضافية للـ AI:</label>
          <textarea name="aiSystemPrompt" rows="4">${esc(config.aiSystemPrompt || '')}</textarea>
          <label>الردود التلقائية (كل سطر: الكلمة = الرد):</label>
          <textarea name="autoReplies" rows="5">${esc(autoRepliesText)}</textarea>
          <span class="note">مثال: السلام = وعليكم السلام حياك الله</span>
        </div>

        <button type="submit">💾 حفظ جميع التعديلات فوراً</button>
      </form>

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
```js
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

const DEFAULT_STAFF_CHANNEL_ID = '1586054550601732290';
const DEFAULT_STAFF_ROLE_ID = '1586054395408154727';

const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD;
const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const staffTickets = new Set();

const configPath = path.join(__dirname, 'config.json');
let availableModelsCache = [];
let exhaustedModels = new Set();

const ticketWaitTimers = new Map();
const ticketNotifiedSet = new Set();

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
    if (!logChannel) {
      console.warn('⚠️ ما لقيت روم اسمه ticket-log عشان أرسل السجل!');
      return false;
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
  if (!modelsRes.ok) {
    throw new Error(`فشل جلب الموديلات من Groq: ${modelsRes.status}`);
  }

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
  console.log(`⚡ الموديلات الجاهزة: ${availableModelsCache.join(', ')}`);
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
    } catch (err) {
      console.error('Image Error:', err.message);
    }
  }

  if (!parts.length) return history;
  const text = message.content.trim() || 'وش في الصورة؟';
  const last = history.map(h => h.role).lastIndexOf('user');
  const rest = last >= 0 ? history.filter((_, i) => i !== last) : history;
  return [...rest, { role: 'user', content: [{ type: 'text', text }, ...parts] }];
}

async function askAI(systemPrompt, historyMessages, maxTokens = 500, temperature = 0.7) {
  const targets = [];
  const hasImage = historyMessages.some(m => Array.isArray(m.content));

  if (hasImage && !process.env.GEMINI_API_KEY) return 'ما أقدر أشوف الصور الحين، اكتب لي وش فيها.';
  if (!process.env.GROQ_API_KEY && !process.env.GEMINI_API_KEY) {
    console.error('AI config error: GROQ_API_KEY / GEMINI_API_KEY missing');
    return 'الذكاء الاصطناعي مو مربوط بمفتاح الخدمة الحين. بلغ الإدارة.';
  }

  if (!hasImage && process.env.GROQ_API_KEY) {
    const models = await getAvailableModels(process.env.GROQ_API_KEY).catch(e => {
      console.error(e.message);
      return [];
    });

    for (const model of models.filter(m => !exhaustedModels.has(m)).slice(0, 3)) {
      targets.push({
        model,
        key: process.env.GROQ_API_KEY,
        url: 'https://api.groq.com/openai/v1/chat/completions'
      });
    }
  }

  if (process.env.GEMINI_API_KEY) {
    targets.push({
      model: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
      key: process.env.GEMINI_API_KEY,
      url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
    });
  }

  for (const { model, key, url } of targets) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${key}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: systemPrompt }, ...historyMessages],
          temperature,
          ...(url.includes('google')
            ? { max_tokens: 2000, reasoning_effort: 'low' }
            : { max_tokens: maxTokens })
        }),
        signal: AbortSignal.timeout(hasImage ? 30000 : 25000)
      });

      if (response.status === 429) {
        exhaustedModels.add(model);
        setTimeout(() => exhaustedModels.delete(model), 5 * 60 * 1000);
        continue;
      }

      if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);

      const data = await response.json();
      const text = (data.choices?.[0]?.message?.content || '')
        .replace(/<think>[\s\S]*?(<\/think>|$)/g, '')
        .trim();

      if (text) return text.slice(0, 1900);
    } catch (err) {
      console.error(`خطأ مع الموديل ${model}:`, err.message);
    }
  }

  return 'معليش، الضغط عالي الحين. جرّب بعد دقيقة، أو اكتب "ستاف" في تذكرتك.';
}

const cooldowns = new Map();

async function chatOutsideTicket(message) {
  const config = loadConfig();
  if (!config.aiEnabled || !message.mentions.has(client.user, { ignoreEveryone: true, ignoreRoles: true })) return;
  if (Date.now() - (cooldowns.get(message.author.id) || 0) < 4000) return;

  cooldowns.set(message.author.id, Date.now());

  try {
    await message.channel.sendTyping();
    const fetched = await message.channel.messages.fetch({ limit: 30 });

    const history = [...fetched.values()].reverse()
      .filter(m => (m.content || m.attachments.size) && (
        m.author.id === message.author.id ||
        (m.author.id === client.user.id && m.mentions.repliedUser?.id === message.author.id)
      ))
      .slice(-12)
      .map(m => ({
        role: m.author.id === client.user.id ? 'assistant' : 'user',
        content: m.content.replaceAll(`<@${client.user.id}>`, '').trim() ||
          (m.attachments.size ? '[صورة]' : 'هلا')
      }));

    const prompt = `انت بوت ذكي في سيرفر ديسكورد doha. تسولف بلهجة خليجية، وتساعد في أي سؤال بجواب واضح ومختصر. ما تعرف شي قل ما أدري. ارفض أي طلب غير أخلاقي.\n${config.aiSystemPrompt || ''}`;

    await message.reply({
      content: await askAI(prompt, await attachImages(message, history)),
      allowedMentions: { parse: [], repliedUser: false }
    });
  } catch (err) {
    console.error('Chat Error:', err.message || err);
  }
}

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
    message.channel.type === ChannelType.GuildText &&
        message.channel.name?.startsWith('ticket-');

// 4) أوامر قفل وحذف التكت (للإدارة داخل التكت)
if (isTicketChannel && isAdmin) {
    if (msgLower === '-close') {
        cancelWaitAlert(message.channel.id);

        const overwrites = message.channel.permissionOverwrites.cache;

        for (const [id, ow] of overwrites) {
            if (ow.type === 1 && id !== client.user.id) {
                await message.channel.permissionOverwrites.edit(id, {
                    ViewChannel: false,
                    SendMessages: false
                }).catch(() => {});
            }
        }

        const manageRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId('reopen_ticket')
                .setLabel('فتح التذكرة')
                .setStyle(ButtonStyle.Success),

            new ButtonBuilder()
                .setCustomId('delete_ticket')
                .setLabel('حذف التذكرة نهائياً')
                .setStyle(ButtonStyle.Danger)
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

        if (!await sendTicketTranscript(message.channel, message.author)) {
            await message.channel.send('⚠️ ما انحفظ السجل (تأكد من روم ticket-log)، ما حذفت التذكرة.');
            return;
        }

        setTimeout(() => message.channel.delete().catch(() => {}), 2500);
        return;
    }
}
