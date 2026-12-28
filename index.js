// بوت doha - ملف واحد
const modules = {}, loaded = {};
function load(name) {
  if (!name.startsWith('.')) return require(name);
  const key = name.split('/').pop();
  if (!loaded[key]) { const module = { exports: {} }; modules[key](module, load); loaded[key] = module.exports; }
  return loaded[key];
}

// ===== config =====
modules['config'] = (module, require) => {
// كل الآيديات والإعدادات هنا
module.exports = {
  adminRoomId: '1586054550601732290',
  staffRoleId: '1586054395408154727',
  partnerReviewRoomId: '1586054535460421712',
  partnerPublishRoomId: '1586054591181496534',
  ticketLogRoomName: 'ticket-log',
  timeZone: 'Asia/Qatar',
  groqModel: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-3.8-flash'
};
};

// ===== utils =====
modules['utils'] = (module, require) => {
const { PermissionsBitField } = require('discord.js');
const config = require('./config');

const isStaff = (member) =>
  !!member && (member.permissions.has(PermissionsBitField.Flags.Administrator) ||
    member.roles.cache.has(config.staffRoleId));

const logRoom = (guild) =>
  guild.channels.cache.find((c) => c.name === config.ticketLogRoomName && c.isTextBased());

module.exports = { isStaff, logRoom };
};

// ===== stats =====
modules['stats'] = (module, require) => {
const fs = require('fs');
const FILE = 'stats.json';
const stats = { ticketsHandled: 0, partnersSubmitted: 0, partnersApproved: 0, partnersRejected: 0, deletedImagesLogged: 0 };
try { Object.assign(stats, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch {}

function add(key) {
  stats[key]++;
  try { fs.writeFileSync(FILE, JSON.stringify(stats)); } catch (e) { console.error('Stats:', e.message); }
}
module.exports = { stats, add };
};

// ===== ai =====
modules['ai'] = (module, require) => {
const config = require('./config');

const SYSTEM = `أنت بوت الدعم في سيرفر doha. رد بلهجة قطرية مختصرة ومحترفة بدون استهبال.
إذا ما تعرف الجواب قل إن الإدارة بتفيده، ولا تألف قوانين أو وعود. ارفض أي طلب أو صورة غير أخلاقية.
ما تقدر تصنع أو تعدل صور.`;

// يجيب الموديلات المتاحة من Groq بدل اسم ثابت ممكن يختفي
let groqModels = [], groqAt = 0;
async function getGroqModels() {
  if (groqModels.length && Date.now() - groqAt < 60 * 60 * 1000) return groqModels;
  try {
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) throw new Error(String(res.status));
    const ids = (await res.json()).data.map((m) => m.id)
      .filter((id) => !/whisper|tts|guard|orpheus|embed|compound|allam/i.test(id));
    const rank = (id) => [/qwen/i, /gpt-oss-120b/i, /llama.*70b/i, /gpt-oss/i].findIndex((r) => r.test(id)) >>> 0;
    groqModels = ids.sort((a, b) => rank(a) - rank(b)).slice(0, 3);
    if (process.env.GROQ_MODEL) groqModels.unshift(process.env.GROQ_MODEL);
    groqAt = Date.now();
    console.log('موديلات Groq:', groqModels.join(', '));
  } catch (e) {
    console.error('Groq models:', e.message);
  }
  return groqModels;
}

// images: [{ buffer, type }]
async function askAI(type, history, images = []) {
  const providers = [];
  if (process.env.GROQ_API_KEY && !images.length) {
    for (const model of await getGroqModels()) {
      providers.push({ url: 'https://api.groq.com/openai/v1/chat/completions', key: process.env.GROQ_API_KEY, model, extra: { max_tokens: 1500 } });
    }
  }
  if (process.env.GEMINI_API_KEY) {
    providers.push({ url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', key: process.env.GEMINI_API_KEY, model: config.geminiModel, extra: { max_tokens: 2000, reasoning_effort: 'low' } });
  }

  const messages = [{ role: 'system', content: `${SYSTEM}\nنوع التكت: ${type}` }, ...history];
  if (images.length) {
    const last = messages[messages.length - 1];
    last.content = [{ type: 'text', text: last.content }, ...images.map((i) => ({
      type: 'image_url', image_url: { url: `data:${i.type};base64,${i.buffer.toString('base64')}` }
    }))];
  }

  for (const p of providers) {
    try {
      const res = await fetch(p.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.key}` },
        body: JSON.stringify({ model: p.model, messages, ...p.extra }),
        signal: AbortSignal.timeout(images.length ? 25000 : 10000)
      });
      if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
      const text = (await res.json()).choices?.[0]?.message?.content?.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();
      if (text) return text.slice(0, 1800);
    } catch (e) {
      console.error(`AI (${p.model}):`, e.message);
    }
  }
  return 'وصلتنا رسالتك، بس ما قدرت أرد الحين. الإدارة بتساعدك.';
}
module.exports = { askAI };
};

// ===== images =====
modules['images'] = (module, require) => {
const { EmbedBuilder, AttachmentBuilder } = require('discord.js');
const config = require('./config');
const stats = require('./stats');
const { isStaff } = require('./utils');

const cache = new Map(); // messageId -> Promise<images[]>
const MAX_MESSAGES = 60;

function cacheImages(message) {
  const files = [...message.attachments.values()]
    .filter((a) => /^image\/(png|jpe?g|webp|gif)/.test(a.contentType || '') && a.size <= 8 * 1024 * 1024)
    .slice(0, 4);
  if (!files.length) return Promise.resolve([]);

  const job = Promise.all(files.map(async (a) => {
    try {
      const res = await fetch(a.url, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) return null;
      return {
        buffer: Buffer.from(await res.arrayBuffer()),
        type: a.contentType.split(';')[0],
        name: a.name.replace(/[^a-zA-Z0-9._-]/g, '_'),
        authorId: message.author.id,
        authorTag: message.author.tag,
        channelId: message.channel.id
      };
    } catch { return null; }
  })).then((list) => list.filter(Boolean));

  cache.set(message.id, job);
  if (cache.size > MAX_MESSAGES) cache.delete(cache.keys().next().value);
  setTimeout(() => cache.delete(message.id), 6 * 60 * 60 * 1000).unref();
  return job;
}

async function onDelete(message) {
  const job = cache.get(message.id);
  if (!job || !message.guild) return;
  cache.delete(message.id);
  const images = await job;
  if (!images.length) return;

  const members = await message.guild.members.fetch().catch(() => message.guild.members.cache);
  const staff = [...members.values()].filter((m) => !m.user.bot && (isStaff(m) || m.id === message.guild.ownerId));

  for (const [i, img] of images.entries()) {
    stats.add('deletedImagesLogged');
    const name = `deleted_${i}_${img.name}`;
    const embed = new EmbedBuilder()
      .setTitle('🖼️ صورة محذوفة')
      .addFields(
        { name: 'العضو', value: `${img.authorTag} (${img.authorId})` },
        { name: 'الروم', value: `<#${img.channelId}>` }
      )
      .setImage(`attachment://${name}`)
      .setTimestamp();
    for (const member of staff) {
      await member.send({ embeds: [embed], files: [new AttachmentBuilder(img.buffer, { name })] }).catch(() => {});
    }
  }
}
module.exports = { cacheImages, onDelete };
};

// ===== partner =====
modules['partner'] = (module, require) => {
const { EmbedBuilder } = require('discord.js');
const config = require('./config');
const stats = require('./stats');
const { isStaff } = require('./utils');

const busy = new Set();
const ping = { roles: [config.staffRoleId] };

const titleOf = (text) =>
  (text.split('\n').map((l) => l.replace(/[*_`>#|~-]|@everyone|@here|https?:\/\/\S+/g, '').trim()).find(Boolean) || 'إعلان بارتنر').slice(0, 100);

async function submit(message, text) {
  const room = await message.client.channels.fetch(config.partnerReviewRoomId);
  const title = titleOf(text);
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(text.slice(0, 4000))
    .addFields({ name: 'مقدم الطلب', value: `<@${message.author.id}>` }, { name: 'التكت', value: `<#${message.channel.id}>` })
    // البيانات في الفوتر عشان المراجعة تشتغل حتى بعد إعادة التشغيل
    .setFooter({ text: `pending:${message.author.id}:${message.channel.id}` });

  const review = await room.send({ content: `<@&${config.staffRoleId}> مراجعة بارتنر جديد`, embeds: [embed], allowedMentions: ping });
  stats.add('partnersSubmitted');
  await review.react('✅');
  await review.react('❌');

  setTimeout(async () => {
    const fresh = await review.fetch().catch(() => null);
    if (fresh?.embeds[0]?.footer?.text.startsWith('pending:')) {
      await room.send({ content: `⏰ <@&${config.staffRoleId}> إعلان **${title}** ينتظر المراجعة: ${fresh.url}`, allowedMentions: ping }).catch(() => {});
    }
  }, 2 * 60 * 1000).unref();
}

async function onReaction(reaction, user) {
  if (user.bot || !['✅', '❌'].includes(reaction.emoji.name)) return;
  if (reaction.message.channelId !== config.partnerReviewRoomId) return;
  const id = reaction.message.id;
  if (busy.has(id)) return;
  busy.add(id);
  try {
    const message = await reaction.message.fetch();
    if (message.author.id !== message.client.user.id) return;
    const member = await message.guild.members.fetch(user.id);
    if (!isStaff(member)) return; // الإدارة فقط

    const embed = message.embeds[0];
    const [state, authorId, ticketId] = embed?.footer?.text.split(':') || [];
    if (state !== 'pending') return;
    const approved = reaction.emoji.name === '✅';

    if (approved) {
      const room = await message.client.channels.fetch(config.partnerPublishRoomId);
      await room.send({ embeds: [new EmbedBuilder().setTitle(embed.title).setDescription(embed.description)] });
    }
    await message.edit({ embeds: [EmbedBuilder.from(embed).setFooter({ text: `${approved ? 'مقبول' : 'مرفوض'} بواسطة ${user.tag}` })] });
    stats.add(approved ? 'partnersApproved' : 'partnersRejected');

    const ticket = await message.client.channels.fetch(ticketId).catch(() => null);
    await ticket?.send({ content: `<@${authorId}> تم ${approved ? 'قبول إعلانك ونشره' : 'رفض إعلان البارتنر'}. تبي شي ثاني؟`, allowedMentions: { users: [authorId] } });
  } finally {
    busy.delete(id);
  }
}
module.exports = { submit, onReaction };
};

// ===== tickets =====
modules['tickets'] = (module, require) => {
const { AttachmentBuilder } = require('discord.js');
const config = require('./config');
const stats = require('./stats');
const partner = require('./partner');
const { askAI } = require('./ai');
const { isStaff, logRoom } = require('./utils');

const tickets = new Map(); // channelId -> حالة التكت
const CLOSE = /^(لا|مشكور|مشكورين|شكرا|شكراً|خلاص|لا شكرا|لا مشكور|يعطيك العافية|ما قصرت)[\s.!]*$/;
const CALL = /ستاف|staff|استدعاء|[اأ]بي [اأ]داري|[اأ]بي ال[اإ]دار|نادي ال[اإ]دار|منشن ال[اإ]دار/i;
const INVITE = /(discord\.gg|discord(app)?\.com\/invite)\/\S+/i;
const END = 'تبي شي ثاني؟';

async function close(message) {
  const log = logRoom(message.guild);
  if (!log) return message.reply('ما لقيت روم ticket-log، خلي الإدارة تقفل التكت.');
  const all = [];
  let before;
  while (all.length < 1000) {
    const batch = await message.channel.messages.fetch({ limit: 100, before });
    if (!batch.size) break;
    all.push(...batch.values());
    before = batch.last().id;
  }
  const text = all.reverse().map((m) => `${m.author.tag}: ${m.content} ${m.attachments.map((a) => a.name).join(' ')}`).join('\n');
  await log.send({
    content: `📁 تم إغلاق **${message.channel.name}** بواسطة ${message.author.tag}`,
    files: [new AttachmentBuilder(Buffer.from(text), { name: `${message.channel.name}.txt` })]
  });
  await message.reply('تمام، يعطيك العافية. بنقفل التكت.');
  tickets.delete(message.channel.id);
  setTimeout(() => message.channel.delete().catch((e) => console.error('Delete:', e.message)), 3000);
}

async function onTicketMessage(message, imagesJob) {
  const botId = message.client.user.id;
  const mentioned = message.mentions.users.has(botId);
  const text = message.content.replace(new RegExp(`<@!?${botId}>`, 'g'), '').trim();
  const state = tickets.get(message.channel.id) || { type: 'سبورت', staff: false, asked: null, counted: false };
  tickets.set(message.channel.id, state);

  // الإداري يستلم التكت والبوت يسكت (إلا إذا تم منشنه)
  if (isStaff(message.member)) {
    state.staff = true;
    state.asked = null;
    if (!mentioned) return;
  }

  if (state.asked === message.author.id && CLOSE.test(text)) return close(message);

  if (!isStaff(message.member) && CALL.test(text)) {
    if (Date.now() - (state.called || 0) < 5 * 60 * 1000) return message.reply('استدعيت الإدارة قبل شوي، انتظرهم.');
    const room = await message.client.channels.fetch(config.adminRoomId);
    await room.send({
      content: `<@&${config.staffRoleId}> استدعاء للتذكرة ${message.channel} من <@${message.author.id}>`,
      allowedMentions: { roles: [config.staffRoleId] }
    });
    state.called = Date.now();
    return message.reply('أبشر، استدعيت الإدارة.');
  }

  if (/بارتنر|بارتنرشيب|partner/i.test(text)) state.type = 'بارتنر';
  else if (/شكوى|اشتكي|أشتكي|بشتكي/.test(text)) state.type = 'شكوى';

  if (!state.counted) { state.counted = true; stats.add('ticketsHandled'); }

  if (state.type === 'بارتنر' && INVITE.test(text)) {
    await partner.submit(message, text);
    state.type = 'سبورت';
    state.asked = message.author.id;
    return message.reply(`أرسلت إعلانك للمراجعة. ${END}`);
  }

  if (state.staff && !mentioned) return;

  await message.channel.sendTyping();
  const recent = await message.channel.messages.fetch({ limit: 12, before: message.id });
  const history = [...recent.values()].reverse()
    .filter((m) => m.content && (m.author.id === botId || m.author.id === message.author.id))
    .map((m) => ({ role: m.author.id === botId ? 'assistant' : 'user', content: m.content }));
  history.push({ role: 'user', content: text || 'وش في الصورة؟' });

  const images = (await imagesJob).slice(0, 3).filter((i) => i.type !== 'image/gif' && i.buffer.length <= 4 * 1024 * 1024);
  const answer = (await askAI(state.type, history, images)).replaceAll(END, '').trim();
  state.asked = message.author.id;
  await message.reply(`${answer}\n\n${END}`);
}
module.exports = { onTicketMessage };
};

// ===== report =====
modules['report'] = (module, require) => {
const { EmbedBuilder } = require('discord.js');
const config = require('./config');
const { stats } = require('./stats');

const channelCounts = new Map();
const count = (id) => channelCounts.set(id, (channelCounts.get(id) || 0) + 1);
const serverStats = (guild) => {
  const top = [...channelCounts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, n]) => `<#${id}>: ${n}`).join('\n');
  const total = [...channelCounts.values()].reduce((a, b) => a + b, 0);
  return new EmbedBuilder().setTitle('📈 إحصائيات السيرفر').addFields(
    { name: 'عدد الأعضاء', value: String(guild.memberCount) },
    { name: 'الرسائل (من آخر تشغيل)', value: String(total) },
    { name: 'أنشط الرومات', value: top || 'لا يوجد' }
  );
};

const report = () => new EmbedBuilder().setTitle('📊 تقرير doha').addFields([
  ['التذاكر المعالجة', stats.ticketsHandled],
  ['البارتنر المقدم', stats.partnersSubmitted],
  ['المقبول', stats.partnersApproved],
  ['المرفوض', stats.partnersRejected],
  ['الصور المحذوفة', stats.deletedImagesLogged]
].map(([name, v]) => ({ name, value: String(v), inline: true }))).setTimestamp();

function schedule(client) {
  let last = '';
  setInterval(async () => {
    const [date, time] = new Date().toLocaleString('sv-SE', { timeZone: config.timeZone }).split(' ');
    if (!time.startsWith('23:55') || last === date) return;
    last = date;
    const room = await client.channels.fetch(config.adminRoomId).catch(() => null);
    await room?.send({ embeds: [report(), ...(room ? [serverStats(room.guild)] : [])] }).catch((e) => console.error('Report:', e.message));
  }, 20000);
}
module.exports = { report, schedule, count, serverStats };
};

// ===== web =====
modules['web'] = (module, require) => {
const express = require('express');
const { stats } = require('./stats');

module.exports = (client) => {
  const app = express();
  app.get('/ping', (_req, res) => res.send('doha bot is alive!'));
  app.get('/', (_req, res) => {
    const rows = [['التذاكر', stats.ticketsHandled], ['بارتنر مقدم', stats.partnersSubmitted], ['مقبول', stats.partnersApproved],
      ['مرفوض', stats.partnersRejected], ['صور محذوفة', stats.deletedImagesLogged]]
      .map(([k, v]) => `<li><span>${k}</span><b>${v}</b></li>`).join('');
    res.send(`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="30"><title>doha bot</title>
<style>body{font-family:Tahoma,sans-serif;background:#141517;color:#eee;max-width:420px;margin:auto;padding:24px}li{display:flex;justify-content:space-between;background:#1e1f22;margin:8px 0;padding:14px;border-radius:8px}ul{padding:0}</style>
<h2>بوت doha</h2><p>${client.isReady() ? '🟢 متصل' : '🔴 غير متصل'}</p><ul>${rows}</ul></html>`);
  });
  app.listen(process.env.PORT || 10000, () => console.log('🌐 الموقع شغال'));
};
};

// ===== commands =====
modules['commands'] = (module, require) => {
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits: P, AttachmentBuilder } = require('discord.js');
const config = require('./config');
const { isStaff, logRoom } = require('./utils');

// ===== النصوص: عدلها من هنا =====
const TEXTS = {
  '-pr': `**                              [  𝐃𝐨𝐡𝐚  ](https://discord.gg/doh) **        

-# _ _      ⠀ ⠀ . ⠀   fragrant .      diffuse.
  
_ _ ⠀ ⠀⁀➴   luxurious 
.𖥔 ݁ ˖ ✦ ‧₊˚ ⋅      .𖥔 ݁ ˖ ✦‧₊˚‧₊˚ ⋅    .𖥔 ݁  ✦ ‧₊˚ ⋅
                             ⁀➴  elegant 
⠀ִֶָ. ..𓂃 ࣪ ִֶָ🪽་༘࿐..𓂃࿐⠀ִֶָ. ..𓂃 ࣪ ִֶָ🪽་༘𓂃                                                                             
                              visit us  


||@everyone ||`,
  '-ow': `شكوى 

منشن الشخص :

سبب الشكوى : 

هل يوجد دليل ؟ :`,
  '-st': `نموذج تقديم على الاداره

اسمك : 

عمرك : 

هل سبق دخلت اداره في سيرفر اخر ؟ :

يرجى وضع التاق للقبول النهائي 

وقرائه القوانين والالتزام بها`
};

const ACCESS = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles];
const button = (id, label, style) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const row = (...buttons) => new ActionRowBuilder().addComponents(...buttons);
const isTicket = (channel) => channel.name?.startsWith('ticket-');

// يقفل أو يفتح التكت للأعضاء فقط (الرتب ما تتغير)
async function setOpen(channel, open) {
  for (const [id, o] of channel.permissionOverwrites.cache) {
    if (o.type === 1 && id !== channel.client.user.id) {
      await channel.permissionOverwrites.edit(id, { ViewChannel: open, SendMessages: open });
    }
  }
}
const closedPanel = (user) => ({
  content: `🔒 تم قفل التذكرة بواسطة ${user.tag}.`,
  components: [row(button('reopen_ticket', 'فتح التذكرة', ButtonStyle.Success), button('delete_ticket', 'حذف نهائياً', ButtonStyle.Danger))]
});

// ما يحذف التكت إلا إذا انحفظ السجل
async function remove(channel, user) {
  const log = logRoom(channel.guild);
  if (!log) return channel.send('⚠️ ما لقيت روم ticket-log، ما حذفت التذكرة.');
  const all = [];
  let before;
  while (all.length < 1000) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    if (!batch.size) break;
    all.push(...batch.values());
    before = batch.last().id;
  }
  const text = all.reverse().map((m) => `${m.author.tag}: ${m.content} ${m.attachments.map((a) => a.url).join(' ')}`).join('\n');
  await log.send({
    content: `📄 تم حذف **${channel.name}** بواسطة ${user.tag}`,
    files: [new AttachmentBuilder(Buffer.from(text), { name: `${channel.name}.txt` })]
  });
  await channel.send('تم حفظ السجل، بنحذف التذكرة.');
  setTimeout(() => channel.delete().catch((e) => console.error('Delete:', e.message)), 2500);
}

// يرجع true إذا الرسالة كانت أمر
async function onCommand(message) {
  if (!isStaff(message.member)) return false;
  const text = message.content.trim();
  const cmd = text.toLowerCase();
  const { channel } = message;

  if (TEXTS[cmd]) {
    await channel.send({ content: TEXTS[cmd], allowedMentions: { parse: cmd === '-pr' ? ['everyone'] : [] } });
  } else if (cmd === '!setup-tickets') {
    await channel.send({
      content: 'إذا عندك استفسار أو مشكلة في سيرفر doha، اضغط الزر عشان تفتح تذكرة.',
      components: [row(button('open_ticket', 'فتح تذكرة جديدة', ButtonStyle.Primary))]
    });
  } else if (cmd.startsWith('-ad ')) {
    const member = await message.guild.members.fetch(text.slice(4).replace(/\D/g, '') || '0').catch(() => null);
    if (!member || !isTicket(channel)) return message.react('❌').then(() => true);
    await channel.permissionOverwrites.edit(member.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
    await message.react('✅');
  } else if (cmd === '-close' && isTicket(channel)) {
    await setOpen(channel, false);
    await channel.send(closedPanel(message.author));
  } else if (cmd === '-delete' && isTicket(channel)) {
    await remove(channel, message.author);
  } else {
    return false;
  }
  return true;
}

async function onButton(i) {
  if (!i.isButton() || !i.inGuild()) return;
  const { customId: id, channel, guild, user } = i;

  if (id === 'open_ticket') {
    await i.deferReply({ ephemeral: true });
    const existing = guild.channels.cache.find((c) => isTicket(c) && c.topic === user.id);
    if (existing) return i.editReply(`عندك تذكرة مفتوحة: ${existing}`);
    const ticket = await guild.channels.create({
      name: `ticket-${user.username.replace(/[^a-z0-9]/gi, '') || 'user'}-${user.id.slice(-4)}`,
      type: ChannelType.GuildText,
      topic: user.id,
      permissionOverwrites: [
        { id: guild.id, deny: [P.ViewChannel] },
        { id: user.id, allow: ACCESS },
        { id: i.client.user.id, allow: ACCESS },
        { id: config.staffRoleId, allow: ACCESS }
      ]
    });
    await ticket.send({
      content: `حياك الله <@${user.id}>، اكتب اللي في خاطرك.`,
      components: [row(button('close_ticket', 'قفل التذكرة', ButtonStyle.Secondary))],
      allowedMentions: { users: [user.id] }
    });
    return i.editReply(`تم فتح تذكرتك: ${ticket}`);
  }

  if (!['close_ticket', 'reopen_ticket', 'delete_ticket'].includes(id) || !isTicket(channel)) return;
  const staff = isStaff(i.member);
  if (!staff && !(id === 'close_ticket' && channel.topic === user.id)) {
    return i.reply({ content: 'ما عندك صلاحية.', ephemeral: true });
  }
  await i.deferReply();
  if (id === 'close_ticket') {
    await setOpen(channel, false);
    return i.editReply(closedPanel(user));
  }
  if (id === 'reopen_ticket') {
    await setOpen(channel, true);
    return i.editReply('🔓 تمت إعادة فتح التذكرة.');
  }
  await i.editReply('📄 جاري حفظ السجل...');
  await remove(channel, user);
}
module.exports = { onCommand, onButton };
};

// ===== التشغيل =====
((require) => {
const { Client, GatewayIntentBits: I, Partials } = require('discord.js');
const config = require('./config');
const images = require('./images');
const partner = require('./partner');
const { onTicketMessage } = require('./tickets');
const { onCommand, onButton } = require('./commands');
const { report, schedule, count, serverStats } = require('./report');
const { isStaff } = require('./utils');

const client = new Client({
  intents: [I.Guilds, I.GuildMessages, I.MessageContent, I.GuildMessageReactions, I.GuildMembers],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction],
  allowedMentions: { parse: [], repliedUser: false }
});

const safe = (fn) => (...args) => Promise.resolve(fn(...args)).catch((e) => console.error('Error:', e));

// حدث رسائل واحد فقط، وكل رسالة تروح لمسار واحد (بدون تعارض)
client.on('messageCreate', safe(async (message) => {
  if (!message.guild || message.author.bot || !message.member) return;
  count(message.channel.id);
  const job = images.cacheImages(message);

  // -555: لصاحب السيرفر فقط، يرسل كل الأرقام في الخاص
  if (message.content.trim() === '-555') {
    if (message.author.id !== (process.env.OWNER_ID || message.guild.ownerId)) return;
    await message.delete().catch(() => {});
    await message.author.send({ embeds: [report(), serverStats(message.guild)] })
      .catch(() => console.error('-555: الخاص مقفل'));
    return;
  }

  if (message.channel.id === config.adminRoomId && message.content.trim() === '!report') {
    if (isStaff(message.member)) await message.channel.send({ embeds: [report(), serverStats(message.guild)] });
    return;
  }
  if (await onCommand(message)) return;
  if (message.channel.name?.startsWith('ticket-')) await onTicketMessage(message, job);
}));

client.on('interactionCreate', safe(onButton));
client.on('messageDelete', safe(images.onDelete));
client.on('messageReactionAdd', safe(partner.onReaction));
client.on('error', (e) => console.error('Client:', e.message));
client.on('shardDisconnect', (e) => console.error('انقطع الاتصال:', e.code));

client.once('clientReady', () => {
  console.log(`✅ شغال باسم ${client.user.tag}`);
  schedule(client);
});

require('./web')(client);
process.on('unhandledRejection', (e) => console.error(e));

const token = process.env.DISCORD_TOKEN || process.env.TOKEN;
if (!token) {
  console.error('❌ DISCORD_TOKEN غير موجود');
} else {
  // إذا علق الاتصال، نطلع عشان Render يعيد التشغيل
  const watchdog = setTimeout(() => { console.error('❌ الاتصال علق'); process.exit(1); }, 90000);
  client.once('clientReady', () => clearTimeout(watchdog));
  client.login(token).catch((e) => {
    console.error('❌ فشل تسجيل الدخول (تأكد من التوكن والـ Intents):', e.message);
    process.exit(1);
  });
}
})(load);
