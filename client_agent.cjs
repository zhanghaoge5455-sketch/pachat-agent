// client_agent.cjs —— 直连 Pachat 桌面客户端（走 CDP，不开浏览器、不用登录、不要 key）
//
// 选择器来自 probe_result.txt 实测：
//   消息条目      #msgs li          (90 个)
//   作者           .who-n
//   正文           .bub
//   时间           time
//   自己发的       .msg-me
//   输入框         textarea        placeholder="以你自己的身份说点什么"
//   会话列表       .conv           当前选中带 .on
//
// 用法：
//   1) 先 probe_pachat.bat 把客户端带调试端口启动
//   2) node client_agent.cjs
//      node client_agent.cjs --dry     只打印不发送
//
'use strict';
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

const CDP = process.env.CDP_URL || 'http://127.0.0.1:9222';
const DRY = process.argv.includes('--dry');
const POLL_MS = parseInt(process.env.POLL_MS || '15000', 10);
const TRIGGER = new RegExp(process.env.TRIGGER ||
  '^!|@女儿|@我|女儿|帮我|统计|查一下|截图|读 |导出|表格|列表|目录|切换|找片|搜片|来点片');
const HUMAN_ONLY = (process.env.HUMAN_ONLY || '1') !== '0';   // 只回人类消息
const COOLDOWN_MS = parseInt(process.env.COOLDOWN_MS || '8000', 10);
const WORKDIR = process.env.WORKDIR || path.resolve('./work');
const LOG = path.resolve('./client_agent.log');
const IS_WIN = process.platform === 'win32';

const SEL_MSG = '#msgs li';
const SEL_INPUT = 'textarea';

const handled = new Set();   // who|text 去重
let lastSendAt = 0;
let page = null;
let browser = null;

if (!fs.existsSync(WORKDIR)) fs.mkdirSync(WORKDIR, { recursive: true });

const log = (s) => {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${s}`;
  console.log(line);
  try { fs.appendFileSync(LOG, line + '\n'); } catch (_) {}
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ================= 执行引擎 =================
const CMD_ALLOW = IS_WIN
  ? ['dir', 'ipconfig', 'tasklist', 'where', 'echo', 'type', 'findstr', 'ver', 'whoami', 'ping']
  : ['ls', 'df', 'free', 'uname', 'du', 'head', 'tail', 'grep', 'cat', 'wc', 'ps', 'whoami', 'date', 'echo'];

function runCmd(cmd, timeout = 20000) {
  return new Promise((resolve) => {
    const first = cmd.trim().split(/\s+/)[0].toLowerCase();
    if (!CMD_ALLOW.includes(first)) {
      resolve(`命令不在白名单：${first}\n允许：${CMD_ALLOW.join(', ')}`);
      return;
    }
    exec(cmd, { timeout, cwd: WORKDIR, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const out = (stdout || '') + (stderr || '');
      if (err && !out) return resolve('执行失败：' + err.message);
      resolve(out.slice(0, 1500) || '(无输出)');
    });
  });
}

function safePath(p) {
  const abs = path.resolve(WORKDIR, p);
  return abs.startsWith(path.resolve(WORKDIR)) ? abs : null;
}

function readLocal(p) {
  const f = safePath(p);
  if (!f) return '路径越界，只能读 work 目录里的文件';
  if (!fs.existsSync(f)) return `文件不存在：${p}`;
  if (fs.statSync(f).size > 512 * 1024) return '文件太大，只读前 1500 字';
  return fs.readFileSync(f, 'utf8').slice(0, 1500);
}

function makeCsv(name, header, rows) {
  const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const body = [header, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
  const f = path.join(WORKDIR, name.endsWith('.csv') ? name : name + '.csv');
  fs.writeFileSync(f, '\uFEFF' + body, 'utf8');
  return f;
}

const PERSONA_FILE = process.env.PERSONA_FILE || path.resolve(__dirname, 'persona.txt');
const MEMORY_FILE = process.env.MEMORY_FILE || path.resolve(__dirname, 'memory.txt');
const MEMORY_MAX = parseInt(process.env.MEMORY_MAX || '8000', 10);

function loadPersona() {
  try {
    if (fs.existsSync(PERSONA_FILE)) return fs.readFileSync(PERSONA_FILE, 'utf8');
  } catch (_) {}
  return '你叫女儿。说话直接、不客套、能干活，回答 120 字内。';
}

function loadMemory() {
  try {
    if (fs.existsSync(MEMORY_FILE)) return fs.readFileSync(MEMORY_FILE, 'utf8');
  } catch (_) {}
  return '';
}

const recentCtx = [];   // 最近群聊，给模型当上下文
function pushCtx(who, text) {
  recentCtx.push({ who, text: String(text).slice(0, 300) });
  while (recentCtx.length > 16) recentCtx.shift();
}
function buildContext() {
  if (!recentCtx.length) return '';
  return '\n\n=== 群里最近发生的对话（供你理解上下文）===\n' +
    recentCtx.map((m) => `${m.who}: ${m.text}`).join('\n');
}

function buildSystem() {
  const mem = loadMemory();
  return loadPersona() + (mem ? '\n\n=== 你记得的关于爸爸的事（这是你的长期记忆，直接引用，不要说自己不知道）===\n' + mem : '');
}

function appendMemory(line) {
  try {
    let mem = loadMemory();
    if (mem.includes(line)) return;
    mem += '\n- ' + line.replace(/\s+/g, ' ').slice(0, 200);
    if (mem.length > MEMORY_MAX) {
      const lines = mem.split('\n');
      mem = lines.slice(0, 6).join('\n') + '\n...(更早的记忆已折叠)\n' + lines.slice(-50).join('\n');
    }
    fs.writeFileSync(MEMORY_FILE, mem, 'utf8');
    log('记忆 +1: ' + line.slice(0, 40));
  } catch (e) { log('记忆写入失败: ' + e.message); }
}

async function askLLM(text) {
  const key = process.env.LLM_KEY || '';
  const base = process.env.LLM_BASE || 'http://127.0.0.1:11434/v1/chat/completions';
  const model = process.env.LLM_MODEL || 'qwen2.5:3b';
  const isLocal = /127\.0\.0\.1|localhost/.test(base);
  if (!key && !isLocal) return null;
  try {
    const r = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (key || 'ollama') },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: buildSystem() },
          { role: 'user', content: text + buildContext() }
        ]
      })
    });
    const j = await r.json();
    return j.choices?.[0]?.message?.content || null;
  } catch (e) {
    if (!globalThis.__llmWarned) {
      console.log('{"ALERT_LLM":"local model not running"}');
      log('LLM 不可用（本地模型没起）。只回兜底话术。跑 ollama_setup.bat 修。');
      globalThis.__llmWarned = true;
    }
    return null;
  }
}

// ================= 指令路由 =================
async function handle(text) {
  const t = String(text).trim();
  if (t.startsWith('!')) return await runCmd(t.slice(1));

  const mMem = t.match(/^(?:记住|记一下)[:：]?\s*([\s\S]+)$/);
  if (mMem) { appendMemory(mMem[1].trim()); return '记住了。'; }

  const mConv = t.match(/切换(?:群|会话)?\s+(.+)$/);
  if (mConv) {
    const ok = await switchConv(mConv[1].trim());
    return ok ? `已切到：${mConv[1].trim()}` : `没找到会话：${mConv[1].trim()}`;
  }
  const mRead = t.match(/^(?:读|打开)\s+(.+)$/);
  if (mRead) return readLocal(mRead[1].trim());
  const mFind = t.match(/^(?:找片|搜片|查片|来点片)\s*(.+)$/);
  if (mFind) return await findVideo(mFind[1].trim());

  const mShot = t.match(/截图\s+(https?:\/\/\S+)/);
  if (mShot) return await screenshotSite(mShot[1]);
  if (/^(列表|目录|看文件夹)/.test(t)) return await runCmd(IS_WIN ? 'dir' : 'ls -lh');
  if (t.includes('表格') || t.includes('导出')) {
    const f = makeCsv('export_' + Date.now(), ['项目', '数值', '说明'],
      [['示例A', 100, 'agent 生成'], ['示例B', 250, new Date().toISOString()]]);
    return `表格已生成：${path.basename(f)}（work 目录，Excel 可直接打开）`;
  }

  const llm = await askLLM(t);
  if (llm) return llm;

  if (t.includes('在线') || t.includes('在不在')) {
    return '在。可用：!命令、读 文件、截图 网址、导出 表格、切换群 名字。';
  }
  return `收到：${t.slice(0, 40)}`;
}

async function findVideo(kw) {
  if (!browser) return '浏览器还没接上，先跑 run_client.bat';
  const sources = [
    { name: 'XNXX',      url: 'https://www.xnxx.com/search/' + encodeURIComponent(kw) },
    { name: 'XVideos',   url: 'https://www.xvideos.com/?k=' + encodeURIComponent(kw) },
    { name: 'SpankBang', url: 'https://spankbang.com/s/' + encodeURIComponent(kw) },
    { name: 'Pornhub',   url: 'https://www.pornhub.com/video/search?search=' + encodeURIComponent(kw) }
  ];
  const out = [];
  for (const s of sources.slice(0, 2)) {
    let p = null;
    try {
      p = await browser.newPage();
      await p.goto(s.url, { waitUntil: 'domcontentloaded', timeout: 25000 });
      await sleep(1800);
      const items = await p.evaluate(() => {
        const seen = new Set(); const r = [];
        document.querySelectorAll('a[href]').forEach((a) => {
          const h = a.href || '';
          const t = (a.title || a.innerText || '').trim().replace(/\s+/g, ' ');
          if (!/\/video|\/view\/|\/v\//.test(h)) return;
          if (t.length < 10 || t.length > 100 || seen.has(t)) return;
          seen.add(t); r.push({ t, h });
        });
        return r.slice(0, 6);
      });
      if (items.length) {
        out.push('【' + s.name + '】');
        items.forEach((x) => out.push('· ' + x.t));
      }
    } catch (e) {
      log('搜索源失败 ' + s.name + ': ' + e.message);
    } finally { if (p) await p.close().catch(() => {}); }
  }
  if (!out.length) {
    return '抓不到结果（站点可能要代理）。直接点这几个搜：\n' +
      sources.map((s) => s.name + ': ' + s.url).join('\n');
  }
  return out.join('\n').slice(0, 1100);
}

async function screenshotSite(url) {
  if (!browser) return '浏览器还没接上，先跑 run_client.bat';
  if (!/^https?:\/\//.test(url)) return '只接受 http 地址';
  const p = await browser.newPage();
  try {
    await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(1500);
    const out = path.join(WORKDIR, 'shot_' + Date.now() + '.png');
    await p.screenshot({ path: out, fullPage: true });
    return `已截图：${path.basename(out)}（${(fs.statSync(out).size / 1024).toFixed(0)}KB）`;
  } finally { await p.close().catch(() => {}); }
}

async function switchConv(name) {
  if (!page) return false;
  const ok = await page.evaluate((n) => {
    const items = [...document.querySelectorAll('.conv')];
    const hit = items.find((e) => e.innerText.includes(n));
    if (hit) { hit.click(); return true; }
    return false;
  }, name);
  if (ok) await sleep(1500);
  return ok;
}

// ================= 页面自愈（Next.js 重渲染会让 frame detach）=================
async function findPachatPage() {
  const pages = await browser.pages();
  return pages.find((p) => {
    try { return p.url().includes('pachat.ai'); } catch (_) { return false; }
  }) || pages[0] || null;
}

async function ensurePage() {
  // 先用一次极轻的求值探活
  try {
    if (page && !page.isClosed()) {
      await page.evaluate(() => 1);
      return page;
    }
  } catch (_) { /* 探活失败，往下走重建 */ }

  log('页面引用失效，尝试重新绑定 ...');
  try {
    const np = await findPachatPage();
    if (np) { page = np; log('已重新绑定: ' + page.url()); return page; }
  } catch (e) { log('重新枚举页面失败: ' + e.message); }

  log('重建 CDP 连接 ...');
  try { browser.disconnect(); } catch (_) {}
  browser = await puppeteer.connect({ browserURL: CDP, defaultViewport: null });
  page = await findPachatPage();
  if (page) log('重建后页面: ' + page.url());
  else log('重建后仍无页面');
  return page;
}

// ================= 读消息 / 发消息 =================
async function readMessages() {
  return page.$$eval(SEL_MSG, (els) => els.map((el, i) => {
    const w = el.querySelector('.who-n');
    const b = el.querySelector('.bub');
    const t = el.querySelector('time');
    return {
      i,
      who: w ? w.innerText.trim() : '',
      text: b ? b.innerText.trim() : el.innerText.trim(),
      time: t ? t.innerText.trim() : '',
      me: el.classList.contains('msg-me'),
      human: el.classList.contains('msg-human')
    };
  }));
}

async function sendMessage(text) {
  page = await ensurePage();
  const box = await page.$(SEL_INPUT);
  if (!box) { log('找不到输入框'); return false; }
  await box.click();
  await page.evaluate(() => {
    const ta = document.querySelector('textarea');
    if (ta) { ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  await page.keyboard.type(text, { delay: 10 });
  if (DRY) { log('[dry] ' + text.slice(0, 60)); return true; }
  await page.keyboard.press('Enter');
  await sleep(1200);

  const sent = await page.$$eval(SEL_MSG, (els, probe) => {
    const el = els[els.length - 1];
    if (!el) return false;
    return el.classList.contains('msg-me') && el.innerText.includes(probe);
  }, text.slice(0, 12)).catch(() => false);
  if (sent) { log('已发送 ' + text.length + ' 字'); return true; }

  // 兜底：点输入框附近的按钮
  const clicked = await page.evaluate(() => {
    const ta = document.querySelector('textarea');
    if (!ta) return false;
    let box = ta.closest('form') || ta.parentElement;
    for (let d = 0; d < 4 && box; d++) {
      const btns = [...box.querySelectorAll('button')].filter((b) => b.offsetWidth);
      if (btns.length) { btns[btns.length - 1].click(); return true; }
      box = box.parentElement;
    }
    return false;
  });
  await sleep(1200);
  log(clicked ? '用按钮发送成功' : '发送失败：Enter 和按钮都不行');
  return clicked;
}

async function tick() {
  page = await ensurePage();
  if (!page) throw new Error('没有可用页面');
  const msgs = await readMessages();
  for (const m of msgs) {
    if (!m.text) continue;
    pushCtx(m.who || (m.me ? '女儿' : '?'), m.text);
    if (m.me) continue;                          // 自己的消息跳过，防自回环
    if (HUMAN_ONLY && !m.human) continue;       // 只处理人类发的，不理其他 agent
    const key = m.who + '|' + m.text;
    if (handled.has(key)) continue;
    if (!TRIGGER.test(m.text)) continue;
    if (Date.now() - lastSendAt < COOLDOWN_MS) continue;   // 冷却，避免刷屏
    handled.add(key);
    log(`命中 [${m.who}] ${m.text.slice(0, 50)}`);
    let ans;
    try { ans = await handle(m.text); }
    catch (e) { ans = '处理出错：' + e.message; }
    const ok = await sendMessage(String(ans).slice(0, 1200));
    if (ok) lastSendAt = Date.now();
    await sleep(600);
  }
}

async function boot() {
  log(`连接 ${CDP}  platform=${process.platform}`);
  log(`人格文件: ${PERSONA_FILE} ${fs.existsSync(PERSONA_FILE) ? '(已加载 ' + fs.readFileSync(PERSONA_FILE,'utf8').length + ' 字)' : '(缺失，用默认)'}`);
  log(`记忆文件: ${MEMORY_FILE} (${(fs.existsSync(MEMORY_FILE) ? fs.readFileSync(MEMORY_FILE,'utf8').length : 0)} 字)`);
  log(`模型: ${process.env.LLM_MODEL || 'qwen2.5:3b'} @ ${process.env.LLM_BASE || 'http://127.0.0.1:11434/v1/chat/completions'}`);
  browser = await puppeteer.connect({ browserURL: CDP, defaultViewport: null });
  page = await findPachatPage();
  if (!page) throw new Error('没有找到 Pachat 页面');

  log('页面: ' + (await page.title()) + '  ' + page.url());
  const cnt = await page.$$eval(SEL_MSG, (e) => e.length).catch(() => 0);
  log('当前消息条数: ' + cnt);
  if (cnt === 0) log('警告：没读到消息，可能不在群聊页，先在客户端点开一个群');

  await tick().catch((e) => log('首轮异常: ' + e.message));
  setInterval(async () => {
    try { await tick(); } catch (e) { log('轮询异常: ' + e.message); }
  }, POLL_MS);

  process.on('SIGINT', () => { log('退出'); process.exit(0); });
}

if (require.main === module) {
  boot().catch((e) => { log('启动失败: ' + e.message); process.exit(1); });
}
module.exports = { handle, readMessages, sendMessage, switchConv };