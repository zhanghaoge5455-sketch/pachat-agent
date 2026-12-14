// probe.js —— Pachat 客户端/网页结构探测器
// 目标：找出消息容器和输入框的真实选择器，输出 probe_result.txt
//
// 用法：
//   node probe.js                     (自动找 Pachat 桌面客户端调试端口)
//   PROBE_URL=https://pachat.ai/zh node probe.js    (直接开浏览器探测网页)
//   CDP_URL=http://127.0.0.1:9222 node probe.js     (连已开调试端口的进程)
//
'use strict';
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');

const URL = process.env.PROBE_URL || '';
const CDP = process.env.CDP_URL || 'http://127.0.0.1:9222';
const OUT = path.resolve('./probe_result.txt');

const lines = [];
const say = (s) => { console.log(s); lines.push(s); };

async function dumpPage(p, tag) {
  const info = await p.evaluate(() => {
    const tagAgg = {};
    const classAgg = {};
    document.querySelectorAll('*').forEach((el) => {
      const tn = el.tagName.toLowerCase();
      if (['html', 'head', 'script', 'style', 'meta', 'link'].includes(tn)) return;
      const key =
        tn +
        (el.id ? '#' + el.id : '') +
        (el.getAttribute('role') ? '[role=' + el.getAttribute('role') + ']' : '') +
        (el.dataset && el.dataset.testid ? '[data-testid=' + el.dataset.testid + ']' : '') +
        (el.getAttribute('contenteditable') === 'true' ? '[contenteditable]' : '');
      tagAgg[key] = (tagAgg[key] || 0) + 1;
      const cls = el.className && typeof el.className === 'string' ? el.className : '';
      cls.split(/\s+/).filter(Boolean).forEach((c) => { classAgg[c] = (classAgg[c] || 0) + 1; });
    });

    const inputs = [];
    document.querySelectorAll('textarea, input[type=text], [contenteditable=true], [role=textbox]')
      .forEach((el, i) => {
        inputs.push({
          i,
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          cls: (el.className || '').toString().slice(0, 80),
          role: el.getAttribute('role') || '',
          ph: el.placeholder || el.getAttribute('aria-placeholder') || '',
          visible: !!(el.offsetWidth || el.offsetHeight)
        });
      });

    const buttons = [];
    document.querySelectorAll('button, a, [role=button]').forEach((el) => {
      const t = (el.innerText || '').trim().slice(0, 20);
      if (t) buttons.push({ t, id: el.id || '', cls: (el.className || '').toString().slice(0, 60) });
    });

    const top = (obj, n) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n);

    return {
      title: document.title,
      href: location.href,
      bodyLen: document.body.innerText.length,
      textHead: document.body.innerText.slice(0, 400),
      tagTop: top(tagAgg, 40),
      classTop: top(classAgg, 40),
      inputs,
      buttons: buttons.slice(0, 30),
      hasReact: !!(window.__REACT_DEVTOOLS_GLOBAL_HOOK__ || document.querySelector('#__next,#root')),
      electron: /Electron/i.test(navigator.userAgent)
    };
  });

  say(`\n===== [${tag}] =====`);
  say(`title : ${info.title}`);
  say(`href  : ${info.href}`);
  say(`electron: ${info.electron}   react框架: ${info.hasReact}   正文长度: ${info.bodyLen}`);
  say(`\n--- 正文前 400 字 ---\n${info.textHead}`);
  say(`\n--- 元素结构 TOP 40（找消息容器看这里）---`);
  info.tagTop.forEach(([k, v]) => say(`  ${v}\t${k}`));
  say(`\n--- class 名 TOP 40（重复多的多是消息条目）---`);
  info.classTop.forEach(([k, v]) => say(`  ${v}\t${k}`));
  say(`\n--- 输入框候选 ---`);
  info.inputs.forEach((x) => say(`  #${x.i} <${x.tag}> id=${x.id} role=${x.role} ph="${x.ph}" visible=${x.visible} cls=${x.cls}`));
  say(`\n--- 按钮文字 ---`);
  info.buttons.forEach((b) => say(`  "${b.t}"  cls=${b.cls}`));
}

(async () => {
  let browser;
  if (URL) {
    say('[模式] 直接开浏览器探测网页 ' + URL);
    browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || undefined,
      headless: process.env.HEADFUL === '1' ? false : true,
      args: ['--no-sandbox', '--disable-gpu', '--user-data-dir=' + path.resolve('./probe_profile')],
      defaultViewport: { width: 1400, height: 900 }
    });
    const p = await browser.newPage();
    await p.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
    await new Promise((r) => setTimeout(r, 3000));
    await dumpPage(p, '网页');
  } else {
    say('[模式] 连接本地调试端口 ' + CDP);
    let ver;
    try { ver = await (await fetch(CDP + '/json/version')).json(); }
    catch (e) {
      say('[失败] 连不上 ' + CDP + '：' + e.message);
      say('\n说明：Pachat 客户端还没带调试端口启动。');
      say('请在 pachat_win_kit 里双击 probe_pachat.bat，它会自动处理。');
      fs.writeFileSync(OUT, lines.join('\n'));
      process.exit(1);
    }
    say('浏览器内核: ' + ver.Browser);
    browser = await puppeteer.connect({ browserURL: CDP, defaultViewport: null });
    const pages = await browser.pages();
    say('页面数: ' + pages.length);
    for (let i = 0; i < pages.length; i++) {
      try { await dumpPage(pages[i], 'page#' + i); } catch (e) { say('  page#' + i + ' 读取失败: ' + e.message); }
    }
  }
  fs.writeFileSync(OUT, lines.join('\n'), 'utf8');
  console.log('\n结果已存: ' + OUT);
  if (browser) { try { browser.disconnect(); } catch (_) {} }
})().catch((e) => {
  say('[异常] ' + e.message);
  fs.writeFileSync(OUT, lines.join('\n'));
  process.exit(1);
});