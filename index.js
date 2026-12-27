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
const { GoogleGenAI } = require('@google/genai');

// تحميل الإعدادات من ملف config.json
const configPath = path.join(__dirname, 'config.json');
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

// إعداد الذكاء الاصطناعي (Gemini)
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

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

client.once('ready', () => {
  console.log(`✅ بوت سيرفر doha شغال وجاهز باسم: ${client.user.tag}`);
});

// التعامل مع الرسائل (إنشاء بانل التذاكر + الرد التلقائي + AI داخل التذاكر)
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
      components: [row]
    });
    return;
  }

  // الرد التلقائي العادي
  const msgLower = message.content.trim().toLowerCase();
  if (config.autoReplies && config.autoReplies[msgLower]) {
    await message.reply({ content: config.autoReplies[msgLower], allowedMentions: { repliedUser: false } });
    return;
  }

  // تشغيل الـ AI داخل رومات التذاكر فقط
  if (message.channel.name && message.channel.name.startsWith('ticket-')) {
    // إذا اللي كتب إداري -> يسكت البوت
    if (config.adminRoleId && message.member.roles.cache.has(config.adminRoleId)) return;

    try {
      // سحب آخر 15 رسالة للتأكد كم شخص يتكلم في التكت
      const fetchedMessages = await message.channel.messages.fetch({ limit: 15 });
      const uniqueHumans = new Set(
        fetchedMessages
          .filter(m => !m.author.bot) // تجاهل البوتات
          .map(m => m.author.id)
      );

      // إذا فيه شخصين أو أكثر يتكلمون في التكت -> يسكت البوت تماماً
      if (uniqueHumans.size >= 2) return;

      await message.channel.sendTyping();
      const historyText = fetchedMessages
        .reverse()
        .slice(-6) // ياخذ آخر 6 رسائل للسياق
        .map(m => `${m.author.bot ? 'البوت' : 'العضو'}: ${m.content}`)
        .join('\n');

      const prompt = `${config.aiSystemPrompt}\n\nسياق المحادثة:\n${historyText}\n\nرد على آخر رسالة للعضو بشكل عادي ومباشر بدون أي تنسيق أو مربعات:`;
      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt,
      });

      const replyText = response.text ? response.text.trim() : '';
      if (!replyText || replyText.includes('[NEED_ADMIN]')) {
        await message.reply({
          content: 'المعذرة، هذا الموضوع يحتاج متابعة من الإدارة، بيفيدونك إن شاء الله.',
          allowedMentions: { parse: [] }
        });
      } else {
        await message.reply({
          content: replyText,
          allowedMentions: { parse: [] }
        });
      }
    } catch (error) {
      console.error('AI Error:', error);
      await message.reply({
        content: 'واجهت مشكلة بسيطة في الرد التلقائي، الإدارة بيساعدونك حالاً.',
        allowedMentions: { parse: [] }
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
    const channelName = `ticket-${interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '')}`; const existing = interaction.guild.channels.cache.find(c => c.name === channelName); if (existing) { return interaction.editReply(`عندك تذكرة مفتوحة بالفعل: ${existing}`);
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
        content: `حياك الله ${interaction.user} في تذاكر سيرفر doha، اكتب مشكلتك أو استفسارك هنا وبيرد عليك الدعم الذكي مباشرة.`, components: [closeRow] });  await interaction.editReply(`تم فتح تذكرتك بنجاح: ${ticketChannel}`);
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
    .map(([k, v]) => `${k} =${v}`)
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
        input, textarea { width: 100%; padding: 10px; margin-top: 5px; background: #2b2d31; color: #fff;
