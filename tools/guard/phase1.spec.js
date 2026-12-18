/* 収益化フェーズ1のガード（Playwright を直接使う node スクリプト）
 *  使い方: node tools/guard/phase1.spec.js
 *  - リポジトリのルートを python3 -m http.server で配信して確認する
 *  - 1件でも失敗すると exit 1 */
'use strict';
const { chromium, devices } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const net = require('net');

const ROOT = path.resolve(__dirname, '..', '..');
let failed = 0, passed = 0;
function ok(cond, name, extra) {
  if (cond) { passed++; console.log('  ok   ' + name); }
  else { failed++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}

function freePort() {
  return new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
}
async function startServer() {
  const port = await freePort();
  const proc = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(base + '/config.js'); if (r.ok) return { proc, base }; } catch (e) {}
    await new Promise(r => setTimeout(r, 100));
  }
  proc.kill(); throw new Error('server did not start');
}

/* 外部への通信は止める（テストを速く・安定させるため。ローカル配信のファイルだけ通す） */
async function newPage(browser, base, opts = {}) {
  const ctx = await browser.newContext(opts.device ? Object.assign({}, devices[opts.device]) : opts.viewport ? { viewport: opts.viewport } : {});
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e && e.message || e)));
  await page.route('**/*', route => {
    const u = route.request().url();
    if (u.startsWith(base)) return route.continue();
    return route.abort();
  });
  if (opts.config !== undefined) {
    await page.route('**/config.js*', route => {
      if (opts.config === 404) return route.fulfill({ status: 404, body: 'not found' });
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.LIVE_ALARM_CONFIG = ' + JSON.stringify(opts.config) + ';' });
    });
  }
  return { ctx, page, errors };
}

/* 要素が「表示される状態」か（モーダルが閉じていても、要素自体が隠されていないか） */
async function shown(page, sel) {
  return page.evaluate(s => {
    const el = document.querySelector(s);
    if (!el) return null;
    return !el.hidden && getComputedStyle(el).display !== 'none';
  }, sel);
}

/* 属性を読む（要素がなければ undefined。待たない） */
async function attr(page, sel, name) {
  return page.evaluate(([s, n]) => { const el = document.querySelector(s); return el ? el.getAttribute(n) : undefined; }, [sel, name]);
}

const BASE_CFG = { backendUrl: '', testBackendUrl: '', operator: 'テスト運営', contact: '' };

async function testIndexTip(browser, base) {
  console.log('[Task1] index.html の応援リンク・グッズへの入口');
  // 実物の config.js（tipUrl 空）
  {
    const { ctx, page, errors } = await newPage(browser, base);
    await page.goto(base + '/index.html', { waitUntil: 'load' });
    ok(await page.$('#mSettings #boxSupport') !== null, '#boxSupport が ⚙設定（#mSettings）の中にある');
    ok(await page.$('#lnkTip') !== null, '#lnkTip がある');
    ok(await shown(page, '#lnkTip') === false, 'tipUrl が空なら #lnkTip は非表示');
    ok(await attr(page, '#lnkGoods', 'href') === 'goods.html?utm_source=app&utm_medium=settings', '#lnkGoods の href が goods.html（utm 付き）');
    ok(await attr(page, '#lnkGoods', 'target') === null, '#lnkGoods に target がない（同じタブ）');
    ok(await shown(page, '#lnkGoods') === true, '#lnkGoods は常に表示');
    ok(await page.$('#mSettings #boxSupport #lnkShare') !== null, '「Xで共有」#lnkShare が ⚙設定の #boxSupport の中にある');
    const sh = await page.evaluate(() => { const a = document.querySelector('#lnkShare'); return a ? { href: a.getAttribute('href'), t: a.getAttribute('target'), rel: a.getAttribute('rel') } : null; });
    ok(!!sh && /^https:\/\/twitter\.com\/intent\/tweet\?text=[^&]+&url=https%3A%2F%2Fnagara-alarm\.pages\.dev%2Fabout%3Futm_source%3Dshare%26utm_medium%3Dx$/.test(sh.href) && sh.t === '_blank' && /\bnoopener\b/.test(sh.rel), '#lnkShare は X の共有 URL（about・utm_source=share）・target=_blank・rel=noopener', sh);
    ok(errors.length === 0, '実物の config.js で pageerror 0 件', errors);
    await ctx.close();
  }
  // https の tipUrl
  {
    const url = 'https://ofuse.me/example';
    const { ctx, page, errors } = await newPage(browser, base, { config: Object.assign({}, BASE_CFG, { tipUrl: url }) });
    await page.goto(base + '/index.html', { waitUntil: 'load' });
    ok(await shown(page, '#lnkTip') === true, 'tipUrl が https なら #lnkTip を表示');
    ok(await attr(page, '#lnkTip', 'href') === url, '#lnkTip の href が tipUrl と一致');
    ok(await attr(page, '#lnkTip', 'target') === null, '#lnkTip に target がない（同じタブ）');
    const txt = (await page.evaluate(() => { const e = document.querySelector('#lnkTip'); return e ? e.textContent : ''; })).trim();
    ok(txt === '☕ 開発を応援する（任意。機能は変わりません）', '#lnkTip のラベル', txt);
    ok(errors.length === 0, 'https の tipUrl で pageerror 0 件', errors);
    await ctx.close();
  }
  // 危険・不正な tipUrl
  for (const bad of ['javascript:alert(1)', 'http://x', ' https://x', 'data:text/html,1', 123, null]) {
    const { ctx, page } = await newPage(browser, base, { config: Object.assign({}, BASE_CFG, { tipUrl: bad }) });
    await page.goto(base + '/index.html', { waitUntil: 'load' });
    const href = await attr(page, '#lnkTip', 'href');
    ok(await shown(page, '#lnkTip') === false && !(href && /^(javascript|data|http):/i.test(href)), 'tipUrl=' + JSON.stringify(bad) + ' なら #lnkTip は非表示', href);
    await ctx.close();
  }
  // config.js が読めない
  {
    const { ctx, page, errors } = await newPage(browser, base, { config: 404 });
    await page.goto(base + '/index.html', { waitUntil: 'load' });
    await page.waitForTimeout(300);
    ok(errors.length === 0, 'config.js が 404 でも pageerror 0 件', errors);
    ok(await shown(page, '#lnkTip') === false, 'config.js が 404 なら #lnkTip は非表示');
    ok(await page.isVisible('#btnFirstRun'), 'config.js が 404 でも #btnFirstRun が見える（通常起動・アラーム0件）');
    await ctx.close();
  }
}

async function testGoods(browser, base) {
  console.log('[Task2] goods.html（寝る前セットアップガイド）');
  const fs = require('fs');
  const { ctx, page, errors } = await newPage(browser, base, { viewport: { width: 390, height: 844 }, config: Object.assign({}, BASE_CFG, { operator: 'テスト運営' }) });
  const res = await page.goto(base + '/goods.html', { waitUntil: 'load' });
  ok(res && res.status() === 200, 'goods.html が開ける', res && res.status());
  if (!res || res.status() !== 200) { await ctx.close(); return; }
  ok(await page.$('#backBar') !== null, '帯 #backBar がある');
  ok(await page.$('#backBar a[href="./"]') !== null, '帯に「アプリに戻る」リンク（href="./"）がある');
  const pos = await page.evaluate(() => { const b = document.querySelector('#backBar'); return b ? getComputedStyle(b).position : ''; });
  ok(pos === 'fixed' || pos === 'sticky', '帯の position が fixed か sticky', pos);
  const barTxt = await page.evaluate(() => { const b = document.querySelector('#backBar'); return b ? b.textContent.replace(/\s+/g, ' ') : ''; });
  ok(/アラームはアプリの画面を開いている時だけ鳴ります/.test(barTxt), '帯の文言', barTxt);
  // 下までスクロールしても帯が画面内にある
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(100);
  const barBox = await page.evaluate(() => { const r = document.querySelector('#backBar').getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
  ok(barBox.top >= 0 && barBox.bottom <= 844 && barBox.bottom > 0, '一番下までスクロールしても帯が見えている', barBox);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(100);
  const prY = await page.evaluate(() => {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n; while ((n = w.nextNode())) { if (n.nodeValue.includes('本ページはプロモーション（広告）を含みます')) { const r = n.parentElement.getBoundingClientRect(); return r.bottom; } }
    return null;
  });
  ok(prY !== null && prY < 844, '「本ページはプロモーション（広告）を含みます」が最初の画面内（390×844）', prY);
  const body = await page.evaluate(() => document.body.innerText);
  ok(await page.$eval('#amazonNote', e => e.hidden && /Amazonのアソシエイトとして、テスト運営は適格販売により収入を得ています。/.test(e.textContent)), 'Amazon アソシエイトの文言（運営者名入り・承認まで非表示）');
  ok(!/[¥￥円]/.test(body), '価格表記（¥・円）がない');
  const imgs = await page.evaluate(() => [...document.images].map(i => ({ src: i.getAttribute('src') || '', alt: i.getAttribute('alt') || '', w: i.getAttribute('width'), h: i.getAttribute('height') })));
  ok(!imgs.some(i => /amazon|rakuten|moshimo|media-amazon|ssl-images/i.test(i.src)), '商品画像（amazon/rakuten 等の img）がない', imgs.map(i => i.src));
  ok(imgs.length >= 5 && imgs.every(i => /^\/img\/goods\/[\w-]+\.webp$/.test(i.src)), '画像は /img/goods/*.webp だけ（ヒーロー＋各シーン）', imgs.map(i => i.src));
  ok(imgs.every(i => i.alt.trim() !== '' && i.w && i.h), '画像はすべて alt・width・height 付き', imgs);
  const scripts = await page.evaluate(() => [...document.querySelectorAll('script[src]')].map(s => s.getAttribute('src')));
  ok(scripts.length > 0 && scripts.every(s => /^(config|hp-stats)\.js(\?v=[\d.]+)?$/.test(s)), '<script src> は config.js と hp-stats.js（同じサイト内）だけ', scripts);
  const links = await page.evaluate(() => [...document.querySelectorAll('a[href*="amazon.co.jp"], a[href*="rakuten.co.jp"], a[href*="moshimo.com"]')].map(a => ({ rel: a.getAttribute('rel') || '', t: a.getAttribute('target') })));
  ok(links.length > 0, '商品のテキストリンクがある', links.length);
  ok(links.every(l => /\bsponsored\b/.test(l.rel) && /\bnoopener\b/.test(l.rel) && l.t === '_blank'), '商品リンクは rel="sponsored noopener" target="_blank"');
  ok(!/目覚まし時計/.test(body), '目覚まし時計を商品として紹介していない（このアプリ自体が目覚まし）');
  const night = await page.evaluate(() => { const n = document.querySelector('#night'); return n ? { t: n.textContent, a: [...n.querySelectorAll('a')].map(a => a.getAttribute('href')) } : null; });
  ok(!!night && night.a.includes('guide/iphone-bedtime-settings.html') && night.a.includes('guide/charging-overnight.html') && !night.a.some(h => /moshimo|rakuten|amazon/.test(h)), '「寝る前のコツ」からガイド2本へリンク（商品リンクなし）', night && night.a);
  ok(!!night && night.t.includes('大事な予定の日は、スマホ標準のアラームも一緒にセットしておくと安心です。'), '「寝る前のコツ」に標準アラーム併用の一文');
  const html = fs.readFileSync(path.join(ROOT, 'goods.html'), 'utf8');
  const nAmazon = (html.match(/<a [^>]*href="https:\/\/www\.amazon\.co\.jp[^"]*"/g) || []).length;
  ok(nAmazon === 0, 'Amazon の未提携リンクがない（承認まで楽天のみ）', nAmazon);
  ok(html.includes('<!-- TODO(owner): Amazon の提携承認後、もしも（Amazon）のリンクを追加 -->'), 'Amazon リンク追加の TODO(owner) コメントがある');
  const nRakutenPlain = (html.match(/<a [^>]*href="https:\/\/search\.rakuten\.co\.jp[^"]*"/g) || []).length;
  const nRakutenAff = (html.match(/<a [^>]*href="https:\/\/af\.moshimo\.com\/af\/c\/click\?a_id=5914685&amp;p_id=54&amp;[^"]*url=https%3A%2F%2Fsearch\.rakuten\.co\.jp[^"]*"/g) || []).length;
  const nMoshimo = (html.match(/<a [^>]*href="https:\/\/af\.moshimo\.com[^"]*"/g) || []).length;
  ok(nRakutenPlain === 0 && nRakutenAff >= 10 && nMoshimo === nRakutenAff, '楽天リンクはすべて もしも経由（a_id=5914685・10件以上）', { nRakutenPlain, nRakutenAff, nMoshimo });
  ok(/<meta property="og:image" content="https:\/\/nagara-alarm\.pages\.dev\/img\/goods\/hero\.webp">/.test(html), 'og:image が img/goods/hero.webp');
  ok(/<link rel="canonical" href="https:\/\/nagara-alarm\.pages\.dev\/goods">/.test(html), 'canonical が /goods');
  ok(errors.length === 0, 'goods.html で pageerror 0 件', errors);
  await ctx.close();
  // config.js が読めなくても壊れない
  {
    const { ctx, page, errors } = await newPage(browser, base, { config: 404 });
    await page.goto(base + '/goods.html', { waitUntil: 'load' });
    ok(errors.length === 0, 'config.js が 404 でも goods.html で pageerror 0 件', errors);
    await ctx.close();
  }
  const sm = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
  ok(/<loc>https:\/\/nagara-alarm\.pages\.dev\/goods<\/loc><lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/.test(sm), 'sitemap.xml に /goods（lastmod あり）');
  const about = fs.readFileSync(path.join(ROOT, 'about.html'), 'utf8');
  const faqLock = (about.match(/<summary>画面をロックしても鳴りますか？<\/summary>[\s\S]*?<\/details>/) || [''])[0];
  ok(/<a href="goods\.html">朝を気持ちよく始めるアイテム<\/a>/.test(faqLock), 'about.html の FAQ「画面をロックしても鳴りますか？」から goods.html へリンク');
}

async function testPolicyAbout(browser, base) {
  console.log('[Task3] privacy.html・about.html の文言');
  const fs = require('fs');
  {
    const { ctx, page, errors } = await newPage(browser, base);
    await page.goto(base + '/privacy.html', { waitUntil: 'load' });
    const t4 = await page.evaluate(() => {
      const h = [...document.querySelectorAll('h2')].find(x => /^4\./.test(x.textContent.trim()));
      let el = h && h.nextElementSibling; while (el && el.tagName !== 'TABLE' && el.tagName !== 'H2') el = el.nextElementSibling;
      if (!el || el.tagName !== 'TABLE') return null;
      return { head: [...el.rows[0].cells].map(c => c.textContent.trim()), text: el.textContent, rows: [...el.rows].slice(1).map(r => r.cells.length) };
    });
    ok(!!t4, 'privacy 4章に表がある');
    if (t4) {
      ok(JSON.stringify(t4.head) === JSON.stringify(['送信先', '送信される情報', '目的']), '4章の表のヘッダが3列（送信先／送信される情報／目的）', t4.head);
      ok(t4.rows.every(n => n === 3), '4章の表の各行が3列', t4.rows);
      for (const w of ['fonts.googleapis.com', 'fonts.gstatic.com', 'www.googleapis.com', 'もしもアフィリエイト', 'Amazon', '楽天', '応援']) ok(t4.text.includes(w), '4章の表に「' + w + '」');
    }
    const body = await page.evaluate(() => document.body.innerText);
    ok(body.includes('現在、アプリの画面に広告はありません'), 'アプリの画面に広告がないことを明記している');
    ok(body.includes('最終更新：2026年11月22日'), '最終更新が 2026年11月22日');
    ok(!body.includes('紹介ページの一部（「朝を気持ちよく始めるアイテム」のページ）には'), '「紹介リンクは goods.html だけ」の古い文言がない');
    ok(body.includes('ガイド記事の一部'), '紹介リンクがガイド記事の一部にもあることを明記');
    ok(/IP ?アドレス/.test(body) && body.includes('各社には、通信の仕組み上、IP アドレス'), '表の下に「各社には通信の仕組み上 IP アドレス…」');
    ok(body.includes('紹介リンクについて') && body.includes('アフィリエイトプログラム'), '「紹介リンクについて」段落');
    ok(body.includes('応援は任意で、機能は変わりません'), '5章に「応援は任意で、機能は変わりません」');
    ok(errors.length === 0, 'privacy.html で pageerror 0 件', errors);
    await ctx.close();
  }
  const ph = fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');
  ok(/<script src="config\.js\?v=1\.9\.7"><\/script>/.test(ph), 'privacy.html が config.js?v=1.9.7 を読む');
  const ah = fs.readFileSync(path.join(ROOT, 'about.html'), 'utf8');
  ok(/<script src="config\.js\?v=1\.9\.7"><\/script>/.test(ah), 'about.html が config.js?v=1.9.7 を読む');
  {
    const { ctx, page, errors } = await newPage(browser, base);
    await page.goto(base + '/about.html', { waitUntil: 'load' });
    const faq = await page.evaluate(() => [...document.querySelectorAll('.faq summary')].map(s => s.textContent.trim()));
    ok(faq.includes('広告はありますか？'), 'about の FAQ に「広告はありますか？」', faq);
    const adA = await page.evaluate(() => { const s = [...document.querySelectorAll('.faq summary')].find(x => x.textContent.trim() === '広告はありますか？'); return s ? s.parentElement.querySelector('.a').textContent : ''; });
    ok(adA.includes('アプリの画面（アラームの設定・再生画面・おやすみ画面）には、広告はありません') && adA.includes('使い方ガイド・コラムの一部の記事'), 'FAQ「広告はありますか？」がアプリ画面には無い・記事の一部にある、と書いている', adA);
    const faqLinks = await page.evaluate(() => [...document.querySelectorAll('.faq .a a')].map(a => a.getAttribute('href')));
    for (const g of ['guide/screen-lock-alarm.html', 'guide/iphone-bedtime-settings.html', 'guide/youtube-no-sound.html', 'guide/morning-stream-alarm.html']) ok(faqLinks.includes(g), 'about の FAQ から ' + g + ' へリンク', faqLinks);
    ok(await page.$('#guides .guides a[href="guide/iphone-bedtime-settings.html"]') !== null && await page.$('.final .share a[href^="https://twitter.com/intent/tweet?"][data-cta="share_x"][target="_blank"]') !== null, 'about に使い方ガイドの入口と「Xで共有」リンク');
    const biz = await page.evaluate(() => { const b = document.querySelector('#biz .box.company ul'); return b ? b.textContent : ''; });
    ok(biz.includes('起床時の再生画面・おやすみ画面には広告を表示しません'), '#biz 企業ボックスに「起床時の再生画面・おやすみ画面には広告を表示しません」');
    ok(/紹介ページ（HP）内での掲載/.test(biz), '#biz 企業ボックスに「紹介ページ（HP）内での掲載」');
    ok(await page.$('footer #lnkTip') !== null, 'about の footer に #lnkTip がある');
    ok(await shown(page, 'footer #lnkTip') === false, 'tipUrl が空なら about の #lnkTip は非表示');
    ok(errors.length === 0, 'about.html で pageerror 0 件', errors);
    await ctx.close();
  }
  {
    const url = 'https://ofuse.me/example';
    const { ctx, page } = await newPage(browser, base, { config: Object.assign({}, BASE_CFG, { tipUrl: url }) });
    await page.goto(base + '/about.html', { waitUntil: 'load' });
    ok(await shown(page, 'footer #lnkTip') === true, 'tipUrl が https なら about の #lnkTip を表示');
    ok(await attr(page, 'footer #lnkTip', 'href') === url, 'about の #lnkTip の href が tipUrl と一致');
    await ctx.close();
  }
  for (const bad of ['javascript:alert(1)', 'http://x']) {
    const { ctx, page } = await newPage(browser, base, { config: Object.assign({}, BASE_CFG, { tipUrl: bad }) });
    await page.goto(base + '/about.html', { waitUntil: 'load' });
    ok(await shown(page, 'footer #lnkTip') === false, 'tipUrl=' + JSON.stringify(bad) + ' なら about の #lnkTip は非表示');
    await ctx.close();
  }
  {
    const { ctx, page, errors } = await newPage(browser, base, { config: 404 });
    await page.goto(base + '/about.html', { waitUntil: 'load' });
    ok(errors.length === 0, 'config.js が 404 でも about.html で pageerror 0 件', errors);
    await ctx.close();
  }
}

async function testAppBoot(browser, base) {
  console.log('[Task4] アプリの起動（ルートと test/）');
  for (const u of ['/', '/test/']) {
    const { ctx, page, errors } = await newPage(browser, base);
    await page.goto(base + u, { waitUntil: 'load' });
    await page.waitForTimeout(500);
    ok(errors.length === 0, u + ' で pageerror 0 件', errors);
    ok(await page.isVisible('#btnFirstRun'), u + ' で #btnFirstRun が見える（アラーム0件）');
    const mixed = await page.evaluate(() => ['#ring', '#standby'].map(s => document.querySelector(s)).filter(Boolean)
      .some(el => el.querySelector('#lnkTip, #lnkGoods, #boxSupport, a[href*="goods.html"]')));
    ok(mixed === false, u + ' の #ring・#standby の中に応援・グッズの要素がない');
    const ver = await page.evaluate(() => { const m = document.documentElement.innerHTML.match(/const APP_VERSION = '([\d.]+)'/); return m && m[1]; });
    ok(ver === '1.15.0', u + ' の APP_VERSION が 1.15.0', ver);
    await ctx.close();
  }
}

/* HP の統計（hp-stats.js）：about.html と同じ形で送る・統計オフなら送らない・移動を止めない */
async function testHpStats(browser, base) {
  console.log('[Task6] hp-stats.js（グッズ・ガイド記事の匿名統計）');
  const STATS = 'https://stats.invalid/hp';
  const cfg = Object.assign({}, BASE_CFG, { backendUrl: 'https://prod.invalid/hp', testBackendUrl: STATS });
  async function open(u, pre) {
    const r = await newPage(browser, base, { config: cfg });
    const got = [];
    await r.page.route('https://stats.invalid/**', route => { try { got.push(JSON.parse(route.request().postData() || 'null')); } catch (e) {} return route.fulfill({ status: 200, body: '' }); });
    await r.page.route('https://prod.invalid/**', route => { got.push({ prod: true }); return route.fulfill({ status: 200, body: '' }); });
    if (pre) await r.page.addInitScript(pre);
    await r.page.goto(base + u, { waitUntil: 'load' });
    await r.page.waitForTimeout(300);
    return Object.assign(r, { got });
  }
  const evs = got => got.filter(b => b && b.e).map(b => Object.assign({ c: b.c }, b.e[0]));
  {
    const { ctx, page, errors, got } = await open('/goods.html?utm_source=app&utm_medium=settings');
    let e = evs(got);
    const v = e.find(x => x.n === 'hp_view');
    ok(!!v && v.c.v === 'hp' && v.c.env === 'test' && v.p.pg === 'goods' && v.p.src === 'app' && v.p.med === 'settings' && 'inapp' in v.p && 'w' in v.p, 'goods.html で hp_view（c.v=hp・env=test・pg=goods・utm）を送る', v);
    ok(!got.some(b => b && b.prod), 'テスト環境では本番の backendUrl に送らない');
    // 商品リンクのクリック（テストでは移動だけ止める。hp-stats.js 自体は preventDefault しない）
    const prevented = await page.evaluate(() => {
      const a = document.querySelector('a[href^="https://af.moshimo.com/"]');
      let dp = null;
      document.addEventListener('click', ev => { dp = ev.defaultPrevented; ev.preventDefault(); }, { once: true });
      a.click(); return dp;
    });
    await page.waitForTimeout(200);
    e = evs(got);
    const c = e.find(x => x.n === 'hp_cta' && /^aff:/.test(x.p.where));
    ok(!!c && c.p.pg === 'goods' && c.p.where === 'aff:光で起こすライト', '商品リンクのクリックで hp_cta { where:"aff:<商品名>", pg }', c);
    ok(prevented === false, 'hp-stats.js はクリックの移動を止めない（defaultPrevented=false）', prevented);
    ok(errors.length === 0, 'goods.html（統計あり）で pageerror 0 件', errors);
    await ctx.close();
  }
  {
    const { ctx, errors, got } = await open('/goods.html', () => { localStorage.setItem('liveAlarm.test.v1', JSON.stringify({ settings: { stats: false } })); });
    ok(got.length === 0, '⚙設定で統計オフなら何も送らない', got.length);
    ok(errors.length === 0, '統計オフで pageerror 0 件', errors);
    await ctx.close();
  }
  {
    const { ctx, page, errors, got } = await open('/guide/morning-coffee.html');
    const v = evs(got).find(x => x.n === 'hp_view');
    ok(!!v && v.p.pg === 'guide/morning-coffee', 'ガイド記事で hp_view（pg=guide/morning-coffee）', v);
    await page.evaluate(() => { document.addEventListener('click', ev => ev.preventDefault(), { once: true }); document.querySelector('.share a').click(); });
    await page.waitForTimeout(200);
    const s = evs(got).find(x => x.n === 'hp_cta' && x.p.where === 'share_x');
    ok(!!s && s.p.pg === 'guide/morning-coffee', '「Xで共有」のクリックで hp_cta { where:"share_x" }', s);
    ok(errors.length === 0, 'ガイド記事（統計あり）で pageerror 0 件', errors);
    await ctx.close();
  }
}

/* ガイド記事：統計・共有リンク・紹介リンク */
async function testGuides(browser, base) {
  console.log('[Task7] ガイド記事の統計・共有リンク・紹介リンク');
  const fs = require('fs');
  const ARTS = ['charging-overnight', 'iphone-bedtime-settings', 'morning-coffee', 'morning-routine', 'morning-stream-alarm', 'morning-stretch', 'pc-alarm', 'screen-lock-alarm', 'wake-up-refreshed', 'youtube-no-sound', 'cold-morning', 'new-year-stream'];
  const AFF = ['morning-coffee', 'morning-routine', 'morning-stretch', 'charging-overnight', 'iphone-bedtime-settings'];
  const WINTER = ['cold-morning', 'new-year-stream'];   // 冬の季節記事（紹介リンクは記事チームが入れたもの。数は問わない）
  for (const a of ARTS) {
    const html = fs.readFileSync(path.join(ROOT, 'guide', a + '.html'), 'utf8');
    const scripts = [...html.matchAll(/<script [^>]*src="([^"]+)"/g)].map(m => m[1]);
    ok(scripts.length === 2 && scripts[0].startsWith('../config.js') && scripts[1].startsWith('../hp-stats.js'), a + '：<script src> は config.js → hp-stats.js だけ', scripts);
    const share = html.match(/<p class="share"><a href="([^"]+)" target="_blank" rel="noopener" data-cta="share_x">Xで共有する<\/a><\/p>\n<\/main>/);
    ok(!!share && share[1].startsWith('https://twitter.com/intent/tweet?text=') && share[1].includes('&amp;url=' + encodeURIComponent('https://nagara-alarm.pages.dev/guide/' + a + '?utm_source=share&utm_medium=x')), a + '：末尾（フッターの上）に「Xで共有する」リンク（その記事の URL）');
    const aff = (html.match(/<a [^>]*href="https:\/\/af\.moshimo\.com[^"]*"[^>]*>/g) || []);
    if (AFF.includes(a) || WINTER.includes(a)) {
      ok(aff.length >= 1 && (WINTER.includes(a) || aff.length <= 3), a + '：紹介リンクがある（既存記事は 1〜3 個）', aff.length);
      ok(aff.every(t => /href="https:\/\/af\.moshimo\.com\/af\/c\/click\?a_id=5914685&amp;p_id=54&amp;pc_id=54&amp;pl_id=27059&amp;url=https%3A%2F%2Fsearch\.rakuten\.co\.jp/.test(t) && / target="_blank"/.test(t) && / rel="sponsored noopener"/.test(t)), a + '：紹介リンクは goods.html と同じ形（もしも a_id=5914685・sponsored noopener・_blank）');
    } else {
      ok(aff.length === 0 && !html.includes('本ページはプロモーション'), a + '：紹介リンクなし（困りごと・使い方の記事）', aff.length);
    }
  }
  for (const a of AFF.concat(WINTER)) {
    const { ctx, page, errors } = await newPage(browser, base, { viewport: { width: 390, height: 844 }, config: BASE_CFG });
    await page.goto(base + '/guide/' + a + '.html', { waitUntil: 'load' });
    const prY = await page.evaluate(() => { const e = document.querySelector('.pr'); return e && e.textContent.trim() === '本ページはプロモーション（広告）を含みます' ? e.getBoundingClientRect().bottom : null; });
    ok(prY !== null && prY < 844, a + '：「本ページはプロモーション（広告）を含みます」が最初の画面内', prY);
    const body = await page.evaluate(() => document.body.innerText);
    ok(!/[¥￥]|\d+\s*円/.test(body), a + '：価格表記がない');
    ok(!/目覚まし時計/.test(body), a + '：目覚まし時計を商品として紹介していない');
    ok(await page.evaluate(() => [...document.images].every(i => !/amazon|rakuten|moshimo/i.test(i.src))), a + '：商品画像がない');
    ok(errors.length === 0, a + '：pageerror 0 件', errors);
    await ctx.close();
  }
  {
    const { ctx, page, errors } = await newPage(browser, base, { config: 404 });
    await page.goto(base + '/guide/morning-coffee.html', { waitUntil: 'load' });
    ok(errors.length === 0, 'config.js が 404 でもガイド記事で pageerror 0 件', errors);
    await ctx.close();
  }
}

/* 配信者の共有リンク（?ch=）：追加画面がチャンネル入りで開く・自動で保存しない・鳴る画面に触れない */
async function testChLink(browser, base) {
  console.log('[Task7] 配信者の共有リンク（?ch=）');
  const CH_ID = 'UCabcdefghijklmnopqrstuv';
  const cfg = Object.assign({}, BASE_CFG, { backendUrl: 'https://prod.invalid/x', testBackendUrl: 'https://be.invalid/x' });
  const ALARM = { id: 'aexist1', enabled: false, label: '既存', channelInput: '@exist', channelId: 'UCzzzzzzzzzzzzzzzzzzzzzz', channelTitle: '既存チャンネル', channelThumb: '',
    mode: 'weekday', time: '06:30', days: ['', '06:30', '06:30', '06:30', '06:30', '06:30', ''], skipHolidays: false, volume: 60, preferLive: true, play: 'live' };
  const SEED = JSON.stringify({ alarms: [ALARM], settings: { introSeen: true, consentAt: 1700000000000, stats: true } });
  async function open(u, seed = SEED) {
    const r = await newPage(browser, base, { config: cfg });
    const yt = [], ev = [];
    await r.page.route('https://prod.invalid/**', route => route.fulfill({ status: 200, body: '' }));
    await r.page.route('https://be.invalid/**', route => {
      const req = route.request();
      if (req.method() === 'POST') { try { (JSON.parse(req.postData() || 'null').e || []).forEach(x => ev.push(x)); } catch (e) {} return route.fulfill({ status: 200, body: '' }); }
      const q = new URL(req.url()).searchParams, json = b => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(b) });
      if (q.get('a') === 'yt') {
        const p = q.get('p'), params = JSON.parse(q.get('q') || '{}');
        yt.push({ p, params });
        if (p === 'channels' && (params.forHandle || params.id === CH_ID)) return json({ ok: true, data: { items: [{ id: CH_ID, snippet: { title: 'テスト配信者', thumbnails: {} } }] } });
        return json({ ok: true, data: { items: [] } });
      }
      if (q.get('a') === 'top') return json({ ok: true, list: [] });
      return json({ ok: true });
    });
    if (seed) await r.page.addInitScript(s => { if (!localStorage.getItem('liveAlarm.test.v1')) localStorage.setItem('liveAlarm.test.v1', s); }, seed);
    await r.page.goto(base + u, { waitUntil: 'load' });
    return Object.assign(r, { yt, ev });
  }
  const isOpen = (page, sel) => page.evaluate(s => document.querySelector(s).classList.contains('open'), sel);
  const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem('liveAlarm.test.v1') || '{}').alarms);
  const ringSb = page => page.evaluate(() => ['#ring', '#standby'].map(s => { const el = document.querySelector(s); return el.className + '|' + el.innerHTML; }));
  // 比べる元：ch なしで開いた時の #ring・#standby
  let baseRS;
  {
    const { ctx, page } = await open('/');
    await page.waitForTimeout(400);
    baseRS = await ringSb(page);
    ok(await isOpen(page, '#mEdit') === false, 'ch なしでは追加画面は開かない');
    await ctx.close();
  }
  // @handle
  {
    const { ctx, page, errors, yt, ev } = await open('/?ch=%40testhandle&utm_source=creator');
    await page.waitForSelector('#mEdit.open', { timeout: 3000 }).catch(() => {});
    ok(await isOpen(page, '#mEdit'), '?ch=@handle で追加画面（#mEdit）が開く');
    ok(await page.inputValue('#fChannel') === '@testhandle', '#fChannel に @testhandle が入る', await page.inputValue('#fChannel'));
    ok(await page.textContent('#editTitle') === 'アラームを追加', '新しいアラームの追加画面（編集ではない）');
    await page.waitForFunction(id => editChannel && editChannel.id === id, CH_ID, { timeout: 4000 }).catch(() => {});
    ok(yt.some(x => x.p === 'channels' && x.params.forHandle === '@testhandle'), 'いつもと同じチャンネル確認（channels forHandle）をサーバー経由で行う', yt);
    ok(await page.evaluate(id => !!editChannel && editChannel.id === id && editChannel.title === 'テスト配信者', CH_ID), '確認したチャンネルが追加画面で選ばれた状態になる（保存はまだ）');
    ok(await page.evaluate(() => location.search) === '?utm_source=creator', 'URL から ch だけ消える（utm は残る）', await page.evaluate(() => location.href));
    await page.waitForTimeout(1200);
    const al = await stored(page);
    ok(JSON.stringify(al) === JSON.stringify([ALARM]), '自動で保存しない・既存のアラームは変わらない（保存データ）', al);
    ok(await page.evaluate(a => state.alarms.length === 1 && JSON.stringify(state.alarms[0]) === JSON.stringify(a), ALARM), '自動で保存しない・既存のアラームは変わらない（画面の状態）');
    ok(await isOpen(page, '#mEdit'), '保存は利用者が押すまで追加画面のまま');
    ok(JSON.stringify(await ringSb(page)) === JSON.stringify(baseRS), '#ring・#standby の中身・状態は ch なしの時と同じ');
    ok(!(await isOpen(page, '#ring')) && !(await isOpen(page, '#standby')), '#ring・#standby は開かない');
    await page.evaluate(() => flushStats());
    await page.waitForTimeout(300);
    const e = ev.find(x => x.n === 'ch_link_open');
    ok(!!e && e.p.handle === '@testhandle' && e.p.type === 'handle' && e.p.alarms === 1, '統計 ch_link_open { handle, type, alarms } を1回送る', e);
    ok(ev.filter(x => x.n === 'ch_link_open').length === 1, 'ch_link_open は1回だけ');
    const ao = ev.find(x => x.n === 'app_open');
    ok(!!ao && ao.p.src === 'creator', 'app_open の src=creator', ao && ao.p);
    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(500);
    ok(await isOpen(page, '#mEdit') === false, '再読み込みしても追加画面は開き直さない');
    ok(errors.length === 0, '?ch=@handle で pageerror 0 件', errors);
    await ctx.close();
  }
  // チャンネルID・チャンネルURL
  for (const [q, want, chk] of [
    [CH_ID, CH_ID, x => x.p === 'channels' && x.params.id === CH_ID],
    [encodeURIComponent('https://www.youtube.com/channel/' + CH_ID), CH_ID, x => x.p === 'channels' && x.params.id === CH_ID],
    [encodeURIComponent('https://www.youtube.com/@urlhandle/streams'), '@urlhandle', x => x.p === 'channels' && x.params.forHandle === '@urlhandle'],
  ]) {
    const { ctx, page, errors, yt } = await open('/?ch=' + q);
    await page.waitForSelector('#mEdit.open', { timeout: 3000 }).catch(() => {});
    ok(await isOpen(page, '#mEdit') && await page.inputValue('#fChannel') === want, '?ch=' + decodeURIComponent(q) + ' → 追加画面に ' + want, await page.inputValue('#fChannel'));
    await page.waitForFunction(id => editChannel && editChannel.id === id, CH_ID, { timeout: 4000 }).catch(() => {});
    ok(yt.some(chk), '  チャンネル確認のリクエスト', yt);
    ok(await page.evaluate(() => !/[?&]ch=/.test(location.search)), '  URL から ch が消える');
    ok(errors.length === 0, '  pageerror 0 件', errors);
    await ctx.close();
  }
  // 形が正しくない値は使わない
  for (const bad of ['javascript:alert(1)', 'https://evil.example/@abc', 'https://www.youtube.com.evil.example/@abc', '@a', '<img src=x onerror=alert(1)>', 'UCshort', 'https://www.youtube.com/watch?v=abcdefghijk', 'テストチャンネル', '']) {
    const { ctx, page, errors, yt } = await open('/?ch=' + encodeURIComponent(bad) + '&utm_source=creator');
    await page.waitForTimeout(500);
    ok(await isOpen(page, '#mEdit') === false && yt.length === 0, '?ch=' + JSON.stringify(bad) + ' は無視（追加画面を開かない・確認しない）', yt);
    ok(await page.evaluate(() => location.search) === '?utm_source=creator', '  URL から ch が消える', await page.evaluate(() => location.search));
    ok(JSON.stringify(await stored(page)) === JSON.stringify([ALARM]) && errors.length === 0, '  既存のアラームは変わらない・pageerror 0 件', errors);
    await ctx.close();
  }
  // 初めての人：使い方の案内を先に出し、閉じたあとに追加画面をチャンネル入りで開く
  {
    const { ctx, page, errors } = await open('/?ch=%40firsthandle', null);
    await page.waitForTimeout(400);
    ok(await isOpen(page, '#mIntro') && !(await isOpen(page, '#mEdit')), '初めての人は使い方の案内が先（追加画面はまだ開かない）');
    ok(await page.evaluate(() => /[?&]ch=/.test(location.search)), '案内の間は URL の ch を残す');
    ok(await page.evaluate(() => document.querySelector('#mIntro').classList.contains('welcome') && document.querySelectorAll('#slides .slide').length === 1), '初めての人の案内は「はじめに」1枚');
    await page.click('#introNext');   // 「アラームを作る」を1回押すだけ
    await page.waitForTimeout(150);
    ok(!(await isOpen(page, '#mIntro')) && await isOpen(page, '#mEdit') && await page.inputValue('#fChannel') === '@firsthandle', '「アラームを作る」で追加画面が @firsthandle 入りで開く（空の追加画面ではない）', await page.inputValue('#fChannel'));
    ok(await page.evaluate(() => !!state.settings.consentAt && state.settings.introSeen === true), '  同意（consentAt）と introSeen を記録');
    await page.waitForTimeout(800);
    ok(await page.evaluate(() => state.alarms.length === 0 && !/[?&]ch=/.test(location.search)), '自動で保存しない・URL から ch が消える');
    ok(errors.length === 0, '初めての人の ?ch= で pageerror 0 件', errors);
    await ctx.close();
  }
}

/* 使ってもらうための改善（2026-11-22 の提案 1・2・4・5・6）と、鳴る画面がポップアップの下に隠れない修正 */
async function testActivation(browser, base) {
  console.log('[Task9] はじめに1枚・アラーム0件の画面・統計の wd・PC の QR・Android の画面・鳴る画面の重なり');
  const cfg = Object.assign({}, BASE_CFG, { backendUrl: 'https://prod.invalid/x', testBackendUrl: 'https://be.invalid/x' });
  const VID = 'abcdefghijk', CH = 'UCabcdefghijklmnopqrstuv';
  const PRESET_CH = 'UCKBT9RsmIdJDxoNXUIXvX6A', PVID = 'presetvid01';
  const KEY = 'liveAlarm.test.v1';
  async function open(u, o = {}) {
    const r = await newPage(browser, base, { config: o.config || cfg, device: o.device, viewport: o.viewport });
    const ev = [];
    if (o.clock) await r.page.clock.install({ time: o.clock });
    await r.page.route('https://prod.invalid/**', route => route.fulfill({ status: 200, body: '' }));
    await r.page.route('https://be.invalid/**', async route => {
      const req = route.request();
      if (req.method() === 'POST') { try { (JSON.parse(req.postData() || 'null').e || []).forEach(x => ev.push(x)); } catch (e) {} return route.fulfill({ status: 200, body: '' }); }
      const q = new URL(req.url()).searchParams, json = b => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(b) });
      if (o.ytDelay && q.get('a') === 'yt') await new Promise(res => setTimeout(res, o.ytDelay));   // サーバーの返事が遅い時（本番では数秒かかることがある）
      if (q.get('a') === 'yt') {
        const p = q.get('p'), qq = JSON.parse(q.get('q') || '{}');
        // お試しのチャンネル（佐野勇斗だぞ）の「最新の動画」：ショート・ライブを除いた再生リスト（UULF）と、ふつうの動画1本
        if (p === 'playlistItems' && qq.playlistId === 'UULF' + PRESET_CH.slice(2)) return o.presetNoVideo ? route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ ok: false, status: 404, error: { message: 'not found' } }) }) : json({ ok: true, data: { items: [{ contentDetails: { videoId: PVID } }] } });
        if (p === 'videos' && qq.id === PVID) return json({ ok: true, data: { items: [{ id: PVID, snippet: { title: 'お試しの最新動画', liveBroadcastContent: 'none', publishedAt: '2026-12-17T10:00:00Z', thumbnails: {} } }] } });
        if (p === 'playlistItems') return json({ ok: true, data: { items: [{ contentDetails: { videoId: VID } }] } });
        if (p === 'videos') return json({ ok: true, data: { items: [{ id: VID, snippet: { title: 'テストのライブ配信', liveBroadcastContent: 'live', thumbnails: {} }, liveStreamingDetails: { actualStartTime: '2026-11-22T00:00:00Z' } }] } });
        return json({ ok: true, data: { items: [] } });
      }
      if (q.get('a') === 'top') return json({ ok: true, list: [] });
      return json({ ok: true });
    });
    if (o.seed) await r.page.addInitScript(([k, s]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, s); }, [KEY, JSON.stringify(o.seed)]);
    await r.page.goto(base + u, { waitUntil: 'load' });
    await r.page.waitForTimeout(o.wait || 400);
    return Object.assign(r, { ev });
  }
  const isOpen = (page, sel) => page.evaluate(s => document.querySelector(s).classList.contains('open'), sel);
  const flush = async (page) => { await page.evaluate(() => flushStats()); await page.waitForTimeout(300); };
  const ALARM = { id: 'aseed1', enabled: true, label: '', channelInput: '@seed', channelId: CH, channelTitle: 'テストチャンネル', channelThumb: '',
    mode: 'weekday', time: '06:30', days: ['', '06:30', '06:30', '06:30', '06:30', '06:30', ''], skipHolidays: false, volume: 60, preferLive: true, play: 'live' };
  const SEEN = { introSeen: true, consentAt: 1700000000000, stats: true };

  // (1) 初めて開いた時：「はじめに」1枚・同意の文言・大きな「アラームを作る」→ 追加画面
  {
    const { ctx, page, errors, ev } = await open('/', { device: 'iPhone 13' });
    ok(await isOpen(page, '#mIntro'), '初回は案内（#mIntro）が開く');
    const w = await page.evaluate(() => ({ cls: document.querySelector('#mIntro').classList.contains('welcome'), n: document.querySelectorAll('#slides .slide').length, btn: document.querySelector('#introNext').textContent, txt: document.querySelector('#slides').innerText,
      links: [...document.querySelectorAll('#slides .gfine a')].map(a => a.getAttribute('href')), more: !!document.querySelector('#introMore'), prev: getComputedStyle(document.querySelector('#introPrev')).display, close: getComputedStyle(document.querySelector('#introClose')).display }));
    ok(w.cls && w.n === 1, '初回は「はじめに」1枚だけ（3枚のスライドではない）', w);
    ok(/^アラームを作る/.test(w.btn), '大きなボタンは「アラームを作る」', w.btn);
    ok(w.txt.includes('YouTube 利用規約') && w.txt.includes('同意したものとみなされます') && w.txt.includes('匿名の利用統計') && w.txt.includes('名前やメールアドレスは送りません') && w.txt.includes('プライバシーポリシー'), '同意の文言（YouTube 利用規約・匿名の統計・プライバシーポリシー）がある', w.txt);
    ok(w.links.includes('https://www.youtube.com/t/terms') && w.links.includes('privacy.html'), '同意の文言に利用規約・プライバシーポリシーのリンク', w.links);
    ok(w.txt.includes('この画面を開いたまま'), '大事なこと（画面を開いたままにする）が書いてある');
    ok(w.more && w.prev === 'none' && w.close !== 'none', '「使い方を見る」リンクがあり、「戻る」は出ない・「閉じる」は残る', w);
    await page.click('#introNext');
    await page.waitForTimeout(200);
    ok(!(await isOpen(page, '#mIntro')) && await isOpen(page, '#mEdit'), '「アラームを作る」で追加画面（#mEdit）が開く');
    {
      // 最初のアラームは、お試しのチャンネル（佐野勇斗だぞ・最新の動画）を選んだ状態で開く（空の追加画面は不合格）
      await page.waitForTimeout(300);
      const f = await page.evaluate(() => ({ t: document.querySelector('#editTitle').textContent, v: document.querySelector('#fChannel').value, first: document.querySelector('#mEdit').classList.contains('first'), play: editPlay, ch: editChannel && editChannel.id, res: document.querySelector('#chResult').innerText }));
      ok(f.t === 'まずは1つ作ってみよう' && f.first && f.play === 'video' && f.v === 'https://www.youtube.com/channel/' + PRESET_CH && f.ch === PRESET_CH && f.res.includes('佐野勇斗だぞ'), '  新しいアラームの追加画面に、お試しのチャンネル（佐野勇斗だぞ・最新の動画）が入っている', f);
      await page.waitForTimeout(500);
      const g = await page.evaluate(() => ({ loading: !!(editChannel && editChannel.loading), vid: editChannel && editChannel.latest && editChannel.latest.id, save: document.querySelector('#btnSave').disabled }));
      ok(!g.loading && g.vid === PVID && !g.save, '  流す動画（最新の動画）も確認でき、保存できる', g);
    }
    ok(await page.evaluate(() => !!state.settings.consentAt && state.settings.introSeen === true && JSON.parse(localStorage.getItem('liveAlarm.test.v1')).settings.consentAt > 0), '  同意（consentAt）・introSeen を記録して保存');
    await flush(page);
    const iv = ev.find(x => x.n === 'intro_view'), done = ev.find(x => x.n === 'intro_done');
    ok(!!iv && iv.p.total === 1 && iv.p.w === 1 && !!done && done.p.w === 1 && done.p.consent === true, '統計：intro_view { total:1, w:1 }・intro_done { w:1, consent }', { iv, done });
    const ao = ev.find(x => x.n === 'app_open');
    ok(!!ao && ao.p.wd === 1 && typeof ao.p.lang === 'string' && ao.p.lang.length > 0, '統計：app_open に wd（自動操作のブラウザは 1）と lang', ao && ao.p);
    ok(errors.length === 0, '初回の「はじめに」で pageerror 0 件', errors);
    await ctx.close();
  }
  // (1a) サーバーの返事が遅くても、開いた瞬間に佐野勇斗だぞが入っている。返事の前に閉じたら、その記録が残る
  {
    const { ctx, page, errors, ev } = await open('/', { device: 'iPhone 13', ytDelay: 4000 });
    await page.click('#introNext');
    await page.waitForTimeout(100);
    const f = await page.evaluate(() => ({ t: document.querySelector('#editTitle').textContent, v: document.querySelector('#fChannel').value, ch: editChannel && editChannel.id, res: document.querySelector('#chResult').innerText, loading: !!(editChannel && editChannel.loading) }));
    ok(f.t === 'まずは1つ作ってみよう' && f.v.endsWith(PRESET_CH) && f.ch === PRESET_CH && f.res.includes('佐野勇斗だぞ') && f.res.includes('確認中') && f.loading, 'サーバーの返事が遅くても、開いてすぐ佐野勇斗だぞが入っている（流す動画は確認中）', f);
    await page.waitForTimeout(1500);
    await page.evaluate(() => closeModal('mEdit'));
    await flush(page);
    const shownEv = ev.find(x => x.n === 'preset_shown'), cancel = ev.find(x => x.n === 'editor_cancel');
    ok(!!shownEv && shownEv.p.ch === PRESET_CH, '  統計：返事を待たずに preset_shown', shownEv && shownEv.p);
    ok(!!cancel && cancel.p.preset === 1 && cancel.p.loading === 1 && cancel.p.ch_ok === true && cancel.p.ms >= 1000, '  統計：確認中に閉じると editor_cancel に preset:1・loading:1・ms', cancel && cancel.p);
    ok(errors.length === 0, '返事が遅い時の最初のアラームで pageerror 0 件', errors);
    await ctx.close();
  }
  // (1a') お試しのチャンネルに流せる動画がない時は、いつもの空の追加画面（ライブ）に戻す
  {
    const { ctx, page, errors, ev } = await open('/', { device: 'iPhone 13', presetNoVideo: true });
    await page.click('#introNext');
    await page.waitForTimeout(800);
    const f = await page.evaluate(() => ({ t: document.querySelector('#editTitle').textContent, v: document.querySelector('#fChannel').value, first: document.querySelector('#mEdit').classList.contains('first'), play: editPlay, ch: editChannel }));
    ok(f.t === 'アラームを追加' && !f.first && f.v === '' && f.play === 'live' && !f.ch, '流せる動画がなければ空の追加画面（ライブ）に戻す', f);
    await flush(page);
    const fail = ev.find(x => x.n === 'preset_fail');
    ok(!!fail && fail.p.why === 'novideo', '  統計：preset_fail { why: novideo }', fail && fail.p);
    ok(errors.length === 0, 'お試しのチャンネルに動画がない時 pageerror 0 件', errors);
    await ctx.close();
  }
  // (1b) 「使い方を見る」→ 今までの3枚。最後の「同意してはじめる」でも追加画面
  {
    const { ctx, page, errors } = await open('/', { viewport: { width: 1280, height: 800 } });
    await page.click('#introMore');
    await page.waitForTimeout(150);
    const f = await page.evaluate(() => ({ cls: document.querySelector('#mIntro').classList.contains('welcome'), n: document.querySelectorAll('#slides .slide').length, dots: document.querySelectorAll('#dots i').length, btn: document.querySelector('#introNext').textContent }));
    ok(!f.cls && f.n === 3 && f.dots === 3 && f.btn === '次へ', '「使い方を見る」で今までの3枚のスライドになる', f);
    for (let i = 0; i < 2; i++) { await page.click('#introNext'); await page.waitForTimeout(60); }
    const last = await page.evaluate(() => ({ btn: document.querySelector('#introNext').textContent, txt: document.querySelector('#slides .slide.on').innerText }));
    ok(last.btn === '同意してはじめる' && last.txt.includes('YouTube 利用規約') && last.txt.includes('匿名の利用統計'), '  3枚目は今までどおり同意の文言と「同意してはじめる」', last.btn);
    await page.click('#introNext'); await page.waitForTimeout(150);
    ok(!(await isOpen(page, '#mIntro')) && await isOpen(page, '#mEdit'), '  「同意してはじめる」で追加画面が開く');
    ok(errors.length === 0, '「使い方を見る」で pageerror 0 件', errors);
    await ctx.close();
  }
  // (1c) 個人モード（サーバーなし）でも「はじめに」。APIキーの案内あり・同意の文言なし
  {
    const { ctx, page, errors } = await open('/', { config: BASE_CFG });
    const t = await page.evaluate(() => ({ cls: document.querySelector('#mIntro').classList.contains('welcome'), txt: document.querySelector('#slides').innerText }));
    ok(t.cls && t.txt.includes('APIキー') && !t.txt.includes('同意したものとみなされます'), '個人モードの「はじめに」は APIキーの案内つき・同意の文言なし', t.txt);
    ok(errors.length === 0, '個人モードの「はじめに」で pageerror 0 件', errors);
    await ctx.close();
  }
  // (2) アラーム0件のトップ画面：#firstRun の大きなボタン1つ。「画面を暗くする」「＋ 追加」は隠す
  {
    const { ctx, page, errors, ev } = await open('/', { device: 'iPhone 13' });
    await page.click('#introClose');
    await page.waitForTimeout(200);
    ok(await page.evaluate(() => !!state.settings.consentAt), '「✕ 閉じる」でも今までどおり同意を記録');
    const vis = {}; for (const s of ['#firstRun', '#btnFirstRun', '#btnStandby', '#standbyHint', '#btnAdd', '#alarmList .empty', '.hero']) vis[s] = await page.isVisible(s);
    ok(vis['#firstRun'] && vis['#btnFirstRun'], '0件の時は #firstRun と大きな「＋ 最初のアラームを作る」が見える', vis);
    ok(!vis['#btnStandby'] && !vis['#standbyHint'] && !vis['#btnAdd'] && !vis['#alarmList .empty'] && !vis['.hero'], '  「画面を暗くする」・その説明・「＋ 追加」・空のカードは隠れる', vis);
    const big = await page.evaluate(() => { const b = document.querySelector('#btnFirstRun').getBoundingClientRect(); return { w: b.width, h: b.height, top: b.top }; });
    ok(big.h >= 50 && big.w >= 250 && big.top < 844, '  ボタンは大きく、最初の画面の中にある', big);
    await page.click('#btnFirstRun'); await page.waitForTimeout(150);
    ok(await isOpen(page, '#mEdit') && ['アラームを追加', 'まずは1つ作ってみよう'].includes(await page.textContent('#editTitle')), '  押すと追加画面が開く');
    await flush(page);
    ok(ev.some(x => x.n === 'first_run_add'), '  統計 first_run_add');
    ok(errors.length === 0, '0件の画面で pageerror 0 件', errors);
    await ctx.close();
  }
  {
    const { ctx, page, errors } = await open('/', { seed: { alarms: [ALARM], settings: SEEN }, device: 'iPhone 13' });
    const vis = {}; for (const s of ['#firstRun', '#btnStandby', '#btnAdd', '.hero']) vis[s] = await page.isVisible(s);
    ok(!vis['#firstRun'] && vis['#btnStandby'] && vis['#btnAdd'] && vis['.hero'], 'アラームが1件あれば今までの画面（「画面を暗くする」「＋ 追加」あり・#firstRun なし）', vis);
    ok(!(await isOpen(page, '#mIntro')), '  2回目以降は案内を自動で出さない');
    ok(errors.length === 0, '1件ある画面で pageerror 0 件', errors);
    await ctx.close();
  }
  // (5) PC だけ「スマホで開く」QR コード（静的な SVG・ライブラリなし）
  {
    const { ctx, page, errors } = await open('/', { viewport: { width: 1280, height: 800 }, seed: { alarms: [], settings: SEEN } });
    const q = await page.evaluate(() => { const b = document.querySelector('#pcQr'), s = b && b.querySelector('svg'); return b && { vis: !b.hidden && getComputedStyle(b).display !== 'none', svg: !!s, vb: s && s.getAttribute('viewBox'), label: s && s.getAttribute('aria-label'), d: s && s.querySelector('path[stroke]') && s.querySelector('path[stroke]').getAttribute('d').length, txt: b.innerText }; });
    ok(!!q && q.vis && q.svg && q.vb === '0 0 41 41' && q.d > 500, 'PC では #pcQr（インラインの SVG の QR コード）が見える', q);
    ok(!!q && /https:\/\/nagara-alarm\.pages\.dev\/\?utm_source=qr/.test(q.label) && q.txt.includes('スマホで開く'), '  QR の中身（utm_source=qr）と「スマホで開く」', q && q.label);
    const scripts = await page.evaluate(() => [...document.querySelectorAll('script[src]')].map(s => s.getAttribute('src')));
    ok(scripts.every(x => /^config\.js/.test(x) || x === 'https://www.youtube.com/iframe_api'), '  QR 用のスクリプトは読まない（config.js と YouTube 公式プレーヤーだけ）', scripts);
    ok(errors.length === 0, 'PC の QR で pageerror 0 件', errors);
    await ctx.close();
  }
  {
    const { ctx, page } = await open('/', { device: 'iPhone 13', seed: { alarms: [], settings: SEEN } });
    ok(await page.isVisible('#pcQr') === false, 'スマホでは #pcQr を出さない');
    await ctx.close();
  }
  // (6) 非対応ブラウザ（Android）の画面：「Androidでも使いたい」→ android_wish を送って about.html へ
  {
    const { ctx, page, errors, ev } = await open('/', { device: 'Pixel 5' });
    ok(await isOpen(page, '#block'), 'Android では今までどおり #block（非対応）を出す');
    ok(await page.isVisible('#btnAndroidWish') && await page.textContent('#btnAndroidWish') === 'Androidでも使いたい' && await attr(page, '#btnAndroidWish', 'href') === 'about.html', '  「Androidでも使いたい」ボタン（about.html へのリンク）');
    ok(await page.isVisible('#btnCopyUrl') && (await page.textContent('#blockMsg')).includes('iPhone の Safari 専用'), '  URL をコピー・文言は今までどおり');
    ok(!(await isOpen(page, '#mIntro')), '  #block の時は案内を出さない（今までどおり）');
    await page.evaluate(() => { document.addEventListener('click', e => e.preventDefault(), { once: true }); document.querySelector('#btnAndroidWish').click(); });
    await page.waitForTimeout(500);
    const w = ev.find(x => x.n === 'android_wish');
    ok(!!w && w.p.os === 'android', '  押すと統計 android_wish { os:"android" } を送る（すぐ送信）', w);
    await page.click('#btnAndroidWish');
    await page.waitForURL(/about\.html/, { timeout: 3000 }).catch(() => {});
    ok(/\/about\.html$/.test(page.url()), '  about.html に移動する', page.url());
    ok(errors.length === 0, 'Android の画面で pageerror 0 件', errors);
    await ctx.close();
  }
  // (信頼性) 鳴る画面（#ring）はどのポップアップよりも前・#block と通知（toast）より後ろ
  {
    const { ctx, page, errors } = await open('/', { seed: { alarms: [ALARM], settings: SEEN }, viewport: { width: 390, height: 844 } });
    const z = await page.evaluate(() => { const g = s => +getComputedStyle(document.querySelector(s)).zIndex; return { ring: g('#ring'), block: g('#block'), toast: g('#toast'), modals: [...document.querySelectorAll('.modal')].map(m => [m.id, g('#' + m.id)]) }; });
    ok(z.modals.every(([, v]) => v < z.ring) && z.ring < z.block && z.ring < z.toast, '#ring の z-index は全ポップアップより上・#block と toast より下', z);
    for (const id of ['mGuide', 'mA2hs', 'mError', 'mReset', 'mEdit', 'mSettings', 'mIntro', 'mInApp']) {
      const top = await page.evaluate(id => {
        openModal(id); document.querySelector('#ring').classList.add('open');
        const b = document.querySelector('#rClose').getBoundingClientRect();
        const el = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        const r = el && el.id;
        document.querySelector('#ring').classList.remove('open'); document.querySelector('#' + id).classList.remove('open');
        return r;
      }, id);
      ok(top === 'rClose', '#' + id + ' を開いたままでも、鳴る画面の「止める」が一番前', top);
    }
    ok(errors.length === 0, '重なりの確認で pageerror 0 件', errors);
    await ctx.close();
  }
  // (信頼性) 本当に鳴らす：1分後のアラーム・サーバーはテスト用の返事・APIキーの取り方（#mGuide）を開いたまま
  //   REAL_FIRE=1 の時は実際の時計で1分待つ（ふだんは Playwright の時計で早送り）
  {
    const real = process.env.REAL_FIRE === '1';
    let start;
    if (real) { start = new Date(); } else { const d = new Date(); start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 8, 0, 50); }
    const at = new Date(start.getTime() + 60 * 1000);
    const hhmm = String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0');
    const A = Object.assign({}, ALARM, { id: 'afire1', mode: 'everyday', time: hhmm, savedAt: start.getTime() - 1000 });
    const { ctx, page, errors, ev } = await open('/', { seed: { alarms: [A], settings: SEEN }, viewport: { width: 390, height: 844 }, clock: real ? undefined : start });
    await page.evaluate(() => openGuide());
    ok(await isOpen(page, '#mGuide') && !(await isOpen(page, '#ring')), '鳴る前：#mGuide が開いている・#ring は閉じている');
    if (real) {
      const ms = at.getTime() - Date.now();
      console.log('       (実際の時計で ' + Math.round(ms / 1000) + ' 秒待ちます：アラーム ' + hhmm + ')');
      await page.waitForFunction(() => document.querySelector('#ring').classList.contains('open'), null, { timeout: ms + 15000, polling: 500 }).catch(() => {});
    } else {
      await page.clock.fastForward(15000);
      await page.waitForFunction(() => document.querySelector('#ring').classList.contains('open'), null, { timeout: 5000 }).catch(() => {});
    }
    ok(await isOpen(page, '#ring'), 'アラームの時刻に #ring が開く（' + (real ? '実際の時計' : '早送り') + '・' + hhmm + '）');
    await page.waitForFunction(() => /テストのライブ配信/.test(document.querySelector('#rName').textContent), null, { timeout: 5000 }).catch(() => {});
    ok((await page.textContent('#rName')).includes('テストのライブ配信'), '  テスト用サーバーの返事のライブ配信を流す', await page.textContent('#rName'));
    const top = await page.evaluate(() => { const r = [], pts = [[0.5, 0.15], [0.5, 0.5]]; for (const [x, y] of pts) { const el = document.elementFromPoint(innerWidth * x, innerHeight * y); r.push(!!(el && el.closest('#ring'))); } const b = document.querySelector('#rClose').getBoundingClientRect(); const c = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); r.push(c && c.id); return r; });
    ok(top[0] && top[1] && top[2] === 'rClose', '  #mGuide を開いたままでも、鳴る画面が一番前（中央・上・「止める」ボタン）', top);
    ok(await isOpen(page, '#mGuide'), '  #mGuide は閉じられていない（鳴る処理は変えていない）');
    await flush(page);
    ok(ev.some(x => x.n === 'alarm_fire' && x.p.ch === CH), '  統計 alarm_fire を送る');
    await page.click('#rClose');
    await page.waitForTimeout(200);
    ok(!(await isOpen(page, '#ring')), '  「止める」で鳴る画面を閉じられる');
    ok(errors.length === 0, '本当に鳴らす確認で pageerror 0 件', errors);
    await ctx.close();
  }
}

/* ---------- 鳴る画面のスヌーズ・「止める」／起きている時のアラーム音／チャンネル検索欄（1.15.0） ----------
 *  YouTube の公式プレーヤーは外に出られないので、iframe_api を偽物に差し替える（呼ばれた順を window.__yt に記録）
 *  window.__ytAllowSound=false の時は「タップなしの音つき再生」を止める（iPhone と同じ） */
const FAKE_YT = `(() => {
  window.__yt = []; if (window.__ytAllowSound === undefined) window.__ytAllowSound = true;
  const later = f => Promise.resolve().then(f);
  window.YT = { PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 }, Player: function (id, o) {
    const self = this, ev = o.events || {}; let st = -1, vid = '', muted = false;
    const log = (n, a) => window.__yt.push(a === undefined ? n : n + ':' + a);
    const set = s => { st = s; later(() => ev.onStateChange && ev.onStateChange({ data: s, target: self })); };
    this.loadVideoById = v => { log('load', v); vid = v; st = -1; };
    this.cueVideoById = v => { log('cue', v); vid = v; set(5); };
    this.playVideo = () => { log('play'); if (muted || window.__ytAllowSound || st === 1) set(1); else st = -1; };
    this.pauseVideo = () => { log('pause'); set(2); };
    this.stopVideo = () => { log('stop'); set(5); };
    this.mute = () => { log('mute'); muted = true; };
    this.unMute = () => { log('unmute'); muted = false; };
    this.isMuted = () => muted;
    this.setVolume = v => {};
    this.seekTo = t => log('seek', t);
    this.getDuration = () => 3600;
    this.getPlayerState = () => st;
    this.getVideoData = () => ({ video_id: vid });
    later(() => ev.onReady && ev.onReady({ target: self }));
  } };
  later(() => window.onYouTubeIframeAPIReady && window.onYouTubeIframeAPIReady());
})();`;

async function openApp(browser, base, o = {}) {
  const cfg = Object.assign({}, BASE_CFG, { backendUrl: 'https://prod.invalid/x', testBackendUrl: 'https://be.invalid/x' });
  const VID = 'abcdefghijk', CH = 'UCabcdefghijklmnopqrstuv';
  const r = await newPage(browser, base, { config: cfg, device: o.device, viewport: o.viewport });
  const ev = [], yt = [];
  if (o.clock) await r.page.clock.install({ time: o.clock });
  await r.page.route('https://prod.invalid/**', route => route.fulfill({ status: 200, body: '' }));
  await r.page.route('https://www.youtube.com/iframe_api', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE_YT }));
  await r.page.route('https://be.invalid/**', async route => {
    const req = route.request();
    if (req.method() === 'POST') { try { (JSON.parse(req.postData() || 'null').e || []).forEach(x => ev.push(x)); } catch (e) {} return route.fulfill({ status: 200, body: '' }); }
    const q = new URL(req.url()).searchParams, json = b => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(b) });
    if (q.get('a') === 'yt') {
      const p = q.get('p'), params = JSON.parse(q.get('q') || '{}');
      yt.push({ p, params });
      if (p === 'search') { await new Promise(res => setTimeout(res, o.searchDelay || 0)); return json({ ok: true, data: { items: [{ snippet: { channelId: CH, channelTitle: 'テスト配信者', thumbnails: {} } }] } }); }
      if (p === 'channels' && (params.forHandle || params.id === CH)) return json({ ok: true, data: { items: [{ id: CH, snippet: { title: 'テスト配信者', thumbnails: {} }, contentDetails: { relatedPlaylists: { uploads: 'UU' + CH.slice(2) } } }] } });
      if (p === 'playlistItems') return json({ ok: true, data: { items: [{ contentDetails: { videoId: VID } }] } });
      if (p === 'videos') return json({ ok: true, data: { items: [{ id: VID, snippet: { title: 'テストのライブ配信', liveBroadcastContent: 'live', thumbnails: {} }, liveStreamingDetails: { actualStartTime: '2026-11-22T00:00:00Z' } }] } });
      return json({ ok: true, data: { items: [] } });
    }
    if (q.get('a') === 'top') return json({ ok: true, list: [] });
    return json({ ok: true });
  });
  if (o.allowSound === false) await r.page.addInitScript(() => { window.__ytAllowSound = false; });
  if (o.hidden) await r.page.addInitScript(() => { Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true }); Object.defineProperty(document, 'hidden', { get: () => true, configurable: true }); });
  if (o.seed) await r.page.addInitScript(([k, s]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, s); }, ['liveAlarm.test.v1', JSON.stringify(o.seed)]);
  await r.page.goto(base + '/', { waitUntil: 'load' });
  await r.page.waitForTimeout(o.wait || 400);
  return Object.assign(r, { ev, yt, VID, CH });
}
const SNZ_ALARM = (id, hhmm, savedAt) => ({ id, enabled: true, label: '', channelInput: '@seed', channelId: 'UCabcdefghijklmnopqrstuv', channelTitle: 'テストチャンネル', channelThumb: '',
  mode: 'everyday', time: hhmm, days: ['', '06:30', '06:30', '06:30', '06:30', '06:30', ''], skipHolidays: false, volume: 60, preferLive: true, play: 'live', savedAt });
const SNZ_SEEN = { introSeen: true, consentAt: 1700000000000, stats: true };
const hm = d => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
const isOpenEl = (page, sel) => page.evaluate(s => document.querySelector(s).classList.contains('open'), sel);
const waitRing = (page, open = true, ms = 6000) => page.waitForFunction(o => document.querySelector('#ring').classList.contains('open') === o, open, { timeout: ms, polling: 100 }).catch(() => {});
const flushEv = async page => { await page.evaluate(() => flushStats()); await page.waitForTimeout(300); };
const ytLog = page => page.evaluate(() => (window.__yt || []).slice());

async function testChSearch(browser, base) {
  console.log('[Task10-A] チャンネル検索欄（名前で検索・検索ボタン・状態表示は入力欄のすぐ下）');
  const { ctx, page, errors, yt } = await openApp(browser, base, { viewport: { width: 390, height: 844 }, seed: { alarms: [], settings: SNZ_SEEN }, searchDelay: 1500 });
  await page.evaluate(() => openEditor(null));
  await page.waitForTimeout(200);
  ok((await attr(page, '#fChannel', 'placeholder') || '').includes('チャンネル名で検索') && await attr(page, '#fChannel', 'enterkeyhint') === 'search', '#fChannel の案内文は「チャンネル名で検索…」・enterkeyhint=search', await attr(page, '#fChannel', 'placeholder'));
  const order = await page.evaluate(() => { const r = document.querySelector('#chResult'); return { prev: r.previousElementSibling && r.previousElementSibling.id, before: !!(r.compareDocumentPosition(document.querySelector('#chTop')) & Node.DOCUMENT_POSITION_FOLLOWING), inBox: !!r.closest('#boxCh') }; });
  ok(order.inBox && order.prev === 'dupListCh' && order.before, '#chResult は入力欄（と複製の一覧）のすぐ後・おすすめ（#chTop）より前', order);
  await page.fill('#fChannel', 'テストチャンネル');
  await page.waitForTimeout(900);
  const hint = await page.evaluate(() => ({ t: document.querySelector('#chResult').innerText, b: !!document.querySelector('#chResult [data-chsearch]') }));
  ok(hint.t.includes('「検索」を押すと探します') && hint.b && yt.filter(x => x.p === 'search').length === 0, '名前を入れると「キーボードの『検索』を押すと探します」と「🔍 検索」ボタン（自動では検索しない）', hint);
  await page.click('#chResult [data-chsearch]');
  await page.waitForTimeout(250);
  const busy = await page.evaluate(() => { const r = document.querySelector('#chResult'), i = document.querySelector('#fChannel'), t = document.querySelector('#chTop'); return { t: r.innerText, gap: Math.round(r.getBoundingClientRect().top - i.getBoundingClientRect().bottom), above: r.getBoundingClientRect().top < t.getBoundingClientRect().top, btn: !!r.querySelector('[data-chsearch]:not([disabled])') }; });
  ok(busy.t.includes('「テストチャンネル」を検索しています'), '「🔍 検索」で「『テストチャンネル』を検索しています…」', busy.t);
  ok(busy.gap >= 0 && busy.gap < 40 && busy.above, '  検索中の表示は入力欄のすぐ下（おすすめより上）', busy);
  ok(!busy.btn && await page.evaluate(() => chBusy), '  検索中は検索ボタンを押せない', busy);
  await page.waitForFunction(() => !!document.querySelector('#chResult [data-cand]'), null, { timeout: 4000 }).catch(() => {});
  ok(await page.$('#chResult [data-cand]') !== null && yt.filter(x => x.p === 'search').length === 1, '  候補が出る（search は1回だけ）', yt.filter(x => x.p === 'search').length);
  // Enter（キーボードの「検索」）でも探す
  await page.fill('#fChannel', 'べつのチャンネル');
  await page.press('#fChannel', 'Enter');
  await page.waitForTimeout(200);
  ok((await page.textContent('#chResult')).includes('「べつのチャンネル」を検索しています'), 'Enter（キーボードの「検索」）でも名前で検索する');
  await page.waitForTimeout(1600);
  // リンク・@ハンドルは今までどおり自動で確認
  const n0 = yt.length;
  await page.fill('#fChannel', '@testhandle');
  await page.waitForFunction(() => editChannel && editChannel.id === 'UCabcdefghijklmnopqrstuv', null, { timeout: 4000 }).catch(() => {});
  ok(yt.slice(n0).some(x => x.p === 'channels' && x.params.forHandle === '@testhandle'), '@ハンドルは今までどおり自動で確認（ボタン不要）');
  ok(errors.length === 0, 'チャンネル検索欄で pageerror 0 件', errors);
  await ctx.close();
}

async function testSnooze(browser, base) {
  console.log('[Task10-B] 鳴る画面の「止める」・スヌーズ');
  const d0 = new Date(), start = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate(), 8, 0, 50), at = new Date(start.getTime() + 10 * 1000);
  const A = SNZ_ALARM('asnz1', hm(at), start.getTime() - 1000);
  // 本番の鳴動 → スヌーズ ×3 → 止める
  {
    const { ctx, page, errors, ev } = await openApp(browser, base, { device: 'iPhone 13', clock: start, seed: { alarms: [A], settings: SNZ_SEEN } });
    await page.clock.fastForward(15000); await waitRing(page);
    ok(await isOpenEl(page, '#ring'), 'アラームの時刻に #ring が開く');
    await page.waitForFunction(() => (window.__yt || []).includes('play'), null, { timeout: 5000 }).catch(() => {});
    const ui = await page.evaluate(() => { const s = document.querySelector('#rSnooze'), c = document.querySelector('#rClose'), b = el => el.getBoundingClientRect(); return { sv: getComputedStyle(s).display !== 'none', st: s.textContent, ct: c.textContent, sh: b(s).height, ch: b(c).height, sw: b(s).width, cw: b(c).width, cp: c.classList.contains('primary'), stop: document.querySelector('#rStopChime').textContent, tap: document.querySelector('#tapSound').textContent }; });
    ok(ui.sv && ui.st === '💤 スヌーズ（5分）' && ui.ct === '止める', '本番の鳴動：大きい「💤 スヌーズ（5分）」と「止める」', ui);
    ok(ui.sh >= 60 && ui.sh > ui.ch && ui.sw > ui.cw && !ui.cp, '  スヌーズが大きい（高さ 60px 以上）・「止める」は普通の大きさ（オレンジではない）', ui);
    ok(ui.stop === 'アラーム音だけ消す' && ui.tap.includes('YouTube の音を出す'), '  「アラーム音だけ消す」・オレンジの「音を出す」ボタンの文言は今まで通り', ui);
    for (let n = 1; n <= 3; n++) {
      const y0 = (await ytLog(page)).length, t0 = await page.evaluate(() => Date.now());
      await page.click('#rSnooze');
      await page.waitForTimeout(300);
      const s = await page.evaluate(() => ({ snz: state.snooze, ring: document.querySelector('#ring').classList.contains('open'), sb: document.querySelector('#standby').classList.contains('open'), nx: document.querySelector('#sbNext').textContent, cancel: getComputedStyle(document.querySelector('#sbSnzCancel')).display !== 'none', prime: getComputedStyle(document.querySelector('#sbPrime')).display, saved: JSON.parse(localStorage.getItem('liveAlarm.test.v1')).snooze }));
      const y1 = (await ytLog(page)).slice(y0);
      ok(!s.ring && s.sb && s.snz && s.snz.n === n && Math.abs(s.snz.at - (t0 + 5 * 60000)) < 3000 && s.snz.vid === 'abcdefghijk' && s.saved && s.saved.n === n, `スヌーズ ${n} 回目：#ring を閉じて暗い時計の画面へ・5分後・保存される`, s);
      ok(s.nx.includes('スヌーズ') && s.nx.includes(`${n}/3 回目`) && s.cancel && s.prime === 'none', '  暗い画面に「💤 スヌーズ：…（' + n + '/3 回目）」と「スヌーズをやめる」（「朝の音を準備する」は出さない）', s.nx);
      ok(y1.includes('pause') && !y1.includes('stop') && !y1.some(x => /^load:/.test(x)), '  YouTube は一時停止だけ（stopVideo・loadVideoById しない）', y1);
      // スヌーズ中に暗い画面をタップしても、動画を読み込み直さない（cueNext・primeForMorning のガード）
      await page.click('#sbClock'); await page.waitForTimeout(300);
      await page.clock.fastForward(4 * 60000); await page.waitForTimeout(200);
      await page.click('#sbClock'); await page.waitForTimeout(300);   // 再鳴動の1分前（「起きている」扱いでもスヌーズは待たない）
      const y2 = (await ytLog(page)).slice(y0);
      ok(!y2.some(x => /^(cue|load):/.test(x)) && await page.evaluate(() => !priming && !document.querySelector('#ring').classList.contains('open')), '  スヌーズ中に画面をタップしても動画の差し替え・朝の準備はしない', y2);
      const y3 = (await ytLog(page)).length;
      await page.clock.fastForward(61000); await waitRing(page);
      await page.waitForTimeout(400);
      const r = await page.evaluate(() => ({ ring: document.querySelector('#ring').classList.contains('open'), title: document.querySelector('#rTitle').textContent, snzBtn: getComputedStyle(document.querySelector('#rSnooze')).display !== 'none', snz: state.snooze, cur: current && { snz: current.snz, ever: !!current.everPlayed, vid: current.videoId } }));
      const y4 = (await ytLog(page)).slice(y3);
      ok(r.ring && r.title.includes(`スヌーズ ${n}/3 回目`) && !r.snz && r.cur && r.cur.snz === n && r.cur.vid === 'abcdefghijk', `  5分後にもう一度鳴る（${n}/3 回目）`, r);
      ok(y4.includes('play') && !y4.some(x => /^load:/.test(x)) && y4.some(x => /^seek:/.test(x)), '  同じプレーヤーで続きから再生（読み込み直さない・ライブは最新の位置へ）', y4);
      ok(r.snzBtn === (n < 3), n < 3 ? '  スヌーズボタンはまだ出る' : '  3回スヌーズした後の鳴動ではスヌーズボタンを出さない（「止める」だけ）', r);
      if (n === 3) ok(r.title.includes('スヌーズはここまでです'), '  「スヌーズはここまでです」', r.title);
    }
    await flushEv(page);
    const taps = ev.filter(x => x.n === 'snooze_tap'), fires = ev.filter(x => x.n === 'snooze_fire');
    ok(taps.length === 3 && taps.map(x => x.p.n).join() === '1,2,3' && taps[0].p.min === 5 && taps[0].p.vid === 'abcdefghijk', '統計 snooze_tap { n, min, vid } ×3', taps.map(x => x.p));
    ok(fires.length === 3 && fires.every(x => x.p.same === true) && fires.map(x => x.p.n).join() === '1,2,3', '統計 snooze_fire { n, same:true } ×3', fires.map(x => x.p));
    ok(ev.filter(x => x.n === 'play_start').some(x => x.p.snz === 1), '  再鳴動の play_start に snz');
    await page.click('#rClose'); await page.waitForTimeout(300);
    const end = await page.evaluate(() => ({ ring: document.querySelector('#ring').classList.contains('open'), sb: document.querySelector('#standby').classList.contains('open'), snz: state.snooze }));
    ok(!end.ring && end.sb && !end.snz, '「止める」で閉じて暗い時計の画面へ（スヌーズなし）', end);
    await flushEv(page);
    ok(ev.some(x => x.n === 'ring_close' && x.p.snz === 3), '  統計 ring_close { snz }');
    ok(errors.length === 0, 'スヌーズ ×3 で pageerror 0 件', errors);
    await ctx.close();
  }
  // 音が止められた再鳴動：すぐアラーム音（20秒待たない）
  {
    const { ctx, page, errors, ev } = await openApp(browser, base, { device: 'iPhone 13', clock: start, allowSound: false, seed: { alarms: [A], settings: SNZ_SEEN } });
    await page.clock.fastForward(15000); await waitRing(page);
    await page.waitForFunction(() => chimeOn, null, { timeout: 6000 }).catch(() => {});
    await page.click('#rSnooze'); await page.waitForTimeout(300);
    ok(await page.evaluate(() => !chimeOn && !!state.snooze), 'スヌーズでアラーム音が止まる');
    await page.clock.fastForward(4 * 60000 + 30000); await page.click('#sbClock'); await page.waitForTimeout(200);
    await page.clock.fastForward(31000); await waitRing(page);
    await page.waitForFunction(() => chimeOn, null, { timeout: 6000 }).catch(() => {});
    ok(await page.evaluate(() => chimeOn && getComputedStyle(document.querySelector('#tapSound')).display !== 'none'), '音が止められた再鳴動では、すぐアラーム音＋オレンジのボタン（直前に触っていても 20 秒待たない）');
    await flushEv(page);
    const pb = ev.filter(x => x.n === 'play_blocked');
    ok(pb.length === 2 && pb[1].p.snz === 1 && !pb[1].p.awake, '  統計 play_blocked { snz:1 }（awake なし）', pb.map(x => x.p));
    ok(errors.length === 0, '音が止められた再鳴動で pageerror 0 件', errors);
    await ctx.close();
  }
  // 設定で 10 分 → 再読み込みしても残り、時刻に鳴る（新しいプレーヤー）／10分以上過ぎたら鳴らさない
  {
    const { ctx, page, errors, ev } = await openApp(browser, base, { viewport: { width: 390, height: 844 }, clock: start, seed: { alarms: [A], settings: SNZ_SEEN } });
    await page.evaluate(() => openSettings());
    for (const m of ['15', '10']) { await page.selectOption('#sSnoozeMin', m); }
    await page.click('#btnSaveSettings'); await page.waitForTimeout(200);
    ok(await page.evaluate(() => state.settings.snoozeMin === 10 && JSON.parse(localStorage.getItem('liveAlarm.test.v1')).settings.snoozeMin === 10), '⚙設定でスヌーズの長さを 10 分にできる（5／10／15）');
    ok(JSON.stringify(await page.$$eval('#sSnoozeMin option', os => os.map(o => o.value))) === '["5","10","15"]', '  選べるのは 5／10／15 分');
    await page.clock.fastForward(15000); await waitRing(page);
    ok((await page.textContent('#rSnooze')) === '💤 スヌーズ（10分）', '  鳴る画面のボタンが「スヌーズ（10分）」');
    const t0 = await page.evaluate(() => Date.now());
    await page.click('#rSnooze'); await page.waitForTimeout(300);
    ok(await page.evaluate(t0 => Math.abs(state.snooze.at - (t0 + 10 * 60000)) < 3000, t0), '  10 分後にスヌーズ');
    await page.click('#sbExit'); await page.waitForTimeout(200);
    ok(await page.isVisible('#snzBar') && (await page.textContent('#snzBarTime')).length === 5, '「終了」してもスヌーズは残り、一覧の上に「💤 スヌーズ中」の帯');
    await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(500);
    const kept = await page.evaluate(() => ({ snz: state.snooze, bar: !document.querySelector('#snzBar').hidden && getComputedStyle(document.querySelector('#snzBar')).display !== 'none' }));
    ok(!!kept.snz && kept.snz.n === 1 && kept.bar, '再読み込みしても state.snooze が残る（帯も出る）', kept);
    const left = await page.evaluate(() => state.snooze.at - Date.now());
    await page.clock.fastForward(Math.max(0, left) + 2000); await waitRing(page);
    await page.waitForFunction(() => (window.__yt || []).includes('play'), null, { timeout: 5000 }).catch(() => {});
    ok(await isOpenEl(page, '#ring') && await page.evaluate(() => !state.snooze && current && current.snz === 1), '  再読み込み後も時刻に鳴る');
    ok((await ytLog(page)).includes('load:abcdefghijk'), '  新しいプレーヤーなので動画を読み込んで再生', await ytLog(page));
    await flushEv(page);
    ok(ev.some(x => x.n === 'snooze_fire' && x.p.same === false && x.p.n === 1), '  統計 snooze_fire { same:false }');
    ok(errors.length === 0, '設定・再読み込みで pageerror 0 件', errors);
    await ctx.close();
  }
  {
    const late = { id: 'asnz1', at: start.getTime() - 11 * 60000, n: 1, vid: 'abcdefghijk', vt: 'x', live: true, first: start.getTime() - 16 * 60000 };
    const { ctx, page, errors, ev } = await openApp(browser, base, { viewport: { width: 390, height: 844 }, clock: start, seed: { alarms: [A], settings: SNZ_SEEN, snooze: late } });
    await page.waitForTimeout(1500);
    await flushEv(page);
    ok(!(await isOpenEl(page, '#ring')) && await page.evaluate(() => !state.snooze) && ev.some(x => x.n === 'snooze_missed'), '時刻から 10 分以上過ぎてから開いたスヌーズは鳴らさず捨てる（snooze_missed）');
    ok(errors.length === 0, 'snooze_missed で pageerror 0 件', errors);
    await ctx.close();
  }
  // 編集・削除・オフ・別のアラームでスヌーズを取り消す
  for (const how of ['edit', 'delete', 'toggle', 'other_alarm', 'user']) {
    const B = SNZ_ALARM('aother', hm(new Date(at.getTime() + 2 * 60000)), start.getTime() - 1000);
    const alarms = how === 'other_alarm' ? [A, B] : [A];
    const { ctx, page, errors, ev } = await openApp(browser, base, { viewport: { width: 390, height: 844 }, clock: start, seed: { alarms, settings: SNZ_SEEN } });
    page.on('dialog', d => d.accept());
    await page.clock.fastForward(15000); await waitRing(page);
    await page.click('#rSnooze'); await page.waitForTimeout(300);
    ok(await page.evaluate(() => !!state.snooze), how + '：スヌーズ中');
    if (how === 'user') { await page.click('#sbSnzCancel'); }
    else if (how === 'other_alarm') { await page.clock.fastForward(2 * 60000); await waitRing(page); }
    else {
      await page.click('#sbExit'); await page.waitForTimeout(200);
      if (how === 'toggle') await page.click('[data-card="asnz1"] .sw');
      else {
        await page.evaluate(() => openEditor(state.alarms[0])); await page.waitForTimeout(300);
        await page.waitForFunction(() => !document.querySelector('#btnSave').disabled, null, { timeout: 4000 }).catch(() => {});
        await page.click(how === 'edit' ? '#btnSave' : '#btnDelete');
      }
    }
    await page.waitForTimeout(400);
    const r = await page.evaluate(() => ({ snz: state.snooze, saved: JSON.parse(localStorage.getItem('liveAlarm.test.v1')).snooze, bar: getComputedStyle(document.querySelector('#snzBar')).display, ring: document.querySelector('#ring').classList.contains('open'), title: document.querySelector('#rName').textContent }));
    ok(!r.snz && !r.saved && r.bar === 'none', how + '：スヌーズが取り消される（保存データも）', r);
    if (how === 'other_alarm') ok(r.ring && await page.evaluate(() => ringAlarm && ringAlarm.id === 'aother' && ringSnz === 0), '  別のアラームが普通に鳴る');
    await page.clock.fastForward(6 * 60000); await page.waitForTimeout(400);
    if (how !== 'other_alarm') ok(!(await isOpenEl(page, '#ring')), '  5分たっても鳴らない');
    await flushEv(page);
    ok(ev.some(x => x.n === 'snooze_cancel' && x.p.reason === how), '  統計 snooze_cancel { reason:' + how + ' }', ev.filter(x => x.n === 'snooze_cancel').map(x => x.p));
    ok(errors.length === 0, how + '：pageerror 0 件', errors);
    await ctx.close();
  }
  // テスト再生にはスヌーズなし・「閉じる」
  {
    const { ctx, page, errors } = await openApp(browser, base, { viewport: { width: 390, height: 844 }, seed: { alarms: [A], settings: SNZ_SEEN } });
    await page.click('[data-card="asnz1"] .ahead'); await page.waitForTimeout(150);
    await page.click('[data-play="asnz1"]'); await waitRing(page);
    ok(await page.evaluate(() => getComputedStyle(document.querySelector('#rSnooze')).display === 'none' && document.querySelector('#rClose').textContent === '閉じる'), 'テスト再生ではスヌーズを出さない・「閉じる」のまま');
    ok(errors.length === 0, 'テスト再生で pageerror 0 件', errors);
    await ctx.close();
  }
}

async function testAwakeChime(browser, base) {
  console.log('[Task10-C] 起きている時のアラーム音（20秒待つ・だんだん大きく）');
  const d0 = new Date(), start = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate(), 8, 0, 50), at = new Date(start.getTime() + 10 * 1000);
  const A = SNZ_ALARM('aawk1', hm(at), start.getTime() - 1000);
  const chimeInfo = page => page.evaluate(() => ({ on: chimeOn, src: chimeEl.src, loop: chimeEl.loop, ramp: chimeEl.src === chimeRampURL(60), full: chimeEl.src === chimeURL(60), via: chimeViaSilent, silentFull: silentEl.src === chimeURL(60) }));
  // 直前に触っていた → 20 秒はオレンジのボタンだけ → タップがなければアラーム音（だんだん大きく）
  {
    const { ctx, page, errors, ev } = await openApp(browser, base, { device: 'iPhone 13', clock: start, allowSound: false, seed: { alarms: [A], settings: SNZ_SEEN } });
    await page.click('header h1');   // 鳴る約 10 秒前に操作
    await page.clock.fastForward(12000); await waitRing(page);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#tapSound')).display !== 'none', null, { timeout: 6000 }).catch(() => {});
    let c = await chimeInfo(page);
    const msg = await page.textContent('#rMsg');
    ok(!c.on && await page.isVisible('#tapSound') && /秒後にアラーム音が鳴ります/.test(msg), '直前に操作していた：まずオレンジのボタンだけ（アラーム音はまだ）・残り秒数の案内', { c, msg });
    await page.clock.fastForward(18500); await page.waitForTimeout(200);
    c = await chimeInfo(page);
    ok(!c.on && await page.evaluate(() => chimeEl.paused), '  約 19 秒たってもアラーム音は鳴らない', c);
    await page.clock.fastForward(1500); await page.waitForTimeout(300);
    c = await chimeInfo(page);
    ok(c.on && (c.ramp || c.via), '  20 秒でアラーム音が鳴り始める（だんだん大きくなる音）', c);
    ok(c.ramp && !c.loop, '  音源は 20 秒で大きくなる WAV（ループではない）', c);
    await page.clock.fastForward(26000); await page.waitForTimeout(300);
    c = await chimeInfo(page);
    ok(c.on && ((c.full && c.loop) || (c.via && c.silentFull)), '  ended が来なくても 25 秒でいつもの音量のループに切り替わる', c);
    await flushEv(page);
    const pb = ev.find(x => x.n === 'play_blocked'), cd = ev.find(x => x.n === 'chime_delayed'), ch = ev.find(x => x.n === 'chime');
    ok(!!pb && pb.p.awake === 1 && !!cd && !!ch && ch.p.delay === 20 && ch.p.ramp === 1, '  統計 play_blocked { awake:1 }・chime_delayed・chime { delay:20, ramp:1 }', { pb: pb && pb.p, cd: cd && cd.p, ch: ch && ch.p });
    ok(errors.length === 0, '起きている時の 20 秒待ちで pageerror 0 件', errors);
    await ctx.close();
  }
  // 待っている間にオレンジのボタン → アラーム音は鳴らない
  {
    const { ctx, page, errors } = await openApp(browser, base, { device: 'iPhone 13', clock: start, allowSound: false, seed: { alarms: [A], settings: SNZ_SEEN } });
    await page.click('header h1');
    await page.clock.fastForward(12000); await waitRing(page);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#tapSound')).display !== 'none', null, { timeout: 6000 }).catch(() => {});
    await page.clock.fastForward(8000);
    await page.click('#tapSound'); await page.waitForTimeout(200);
    await page.clock.fastForward(40000); await page.waitForTimeout(300);
    ok(await page.evaluate(() => !chimeOn && chimeEl.paused && !(window.__yt || []).slice(-6).every(x => x !== 'unmute')), '待っている間にオレンジのボタンを押すと、アラーム音は鳴らない（YouTube の音に切り替え）');
    ok(errors.length === 0, 'オレンジのボタンで pageerror 0 件', errors);
    await ctx.close();
  }
  // 直前の操作なし → すぐアラーム音（だんだん大きく）→ ended でいつもの音量のループ
  {
    const { ctx, page, errors, ev } = await openApp(browser, base, { device: 'iPhone 13', clock: start, allowSound: false, seed: { alarms: [A], settings: SNZ_SEEN } });
    await page.clock.fastForward(12000); await waitRing(page);
    await page.waitForFunction(() => chimeOn, null, { timeout: 6000 }).catch(() => {});
    let c = await chimeInfo(page);
    ok(c.on && c.ramp && !c.loop, '操作していない時：止められたらすぐアラーム音（だんだん大きくなる WAV）', c);
    const amp = await page.evaluate(async () => {
      const b = new DataView(await (await fetch(chimeRampURL(60))).arrayBuffer()), n = (b.byteLength - 44) / 2, R = 22050;
      const peak = (s, e) => { let m = 0; for (let i = Math.floor(s * R); i < Math.min(n, e * R); i++) m = Math.max(m, Math.abs(b.getInt16(44 + i * 2, true))); return m; };
      const f = new DataView(await (await fetch(chimeURL(60))).arrayBuffer());
      let full = 0; for (let i = 0; i < (f.byteLength - 44) / 2; i++) full = Math.max(full, Math.abs(f.getInt16(44 + i * 2, true)));
      return { sec: n / R, p0: peak(0, 1.6), p5: peak(8, 9.6), p12: peak(19.2, 20.8), full };
    });
    ok(amp.sec > 20 && amp.sec < 22 && amp.p0 < amp.p5 && amp.p5 < amp.p12 && Math.abs(amp.p0 / amp.full - 0.25) < 0.05 && amp.p12 / amp.full > 0.97, '  音量は 25% から始まり、20 秒で設定音量まで大きくなる', amp);
    await page.evaluate(() => chimeEl.dispatchEvent(new Event('ended')));
    await page.waitForTimeout(200);
    c = await chimeInfo(page);
    ok(c.on && ((c.full && c.loop) || (c.via && c.silentFull)), '  鳴り終わったら（ended）いつもの音量のループに切り替わる', c);
    await flushEv(page);
    ok(!ev.find(x => x.n === 'play_blocked').p.awake && !ev.some(x => x.n === 'chime_delayed'), '  統計 play_blocked に awake なし・chime_delayed なし');
    ok(errors.length === 0, '操作なしの鳴動で pageerror 0 件', errors);
    await ctx.close();
  }
  // 画面が見えていない時（ロック中・別タブ）→ 今までどおり、すぐ設定音量のループ
  {
    const { ctx, page, errors, ev } = await openApp(browser, base, { device: 'iPhone 13', clock: start, allowSound: false, hidden: true, seed: { alarms: [A], settings: SNZ_SEEN } });
    await page.clock.fastForward(12000); await waitRing(page);
    await page.waitForFunction(() => chimeOn, null, { timeout: 6000 }).catch(() => {});
    const c = await chimeInfo(page);
    ok(c.on && ((c.full && c.loop) || (c.via && c.silentFull)) && await page.evaluate(() => !!pending), '画面が見えていない時：今までどおり、すぐ設定音量のループ（だんだん大きくしない・見えたら再生）', c);
    await flushEv(page);
    const ch = ev.find(x => x.n === 'chime');
    ok(!!ch && ch.p.hidden === true && ch.p.ramp === 0, '  統計 chime { hidden:true, ramp:0 }', ch && ch.p);
    ok(errors.length === 0, '画面が見えていない時の鳴動で pageerror 0 件', errors);
    await ctx.close();
  }
}

/* 実際の時計で：次の分にアラーム → 鳴る → スヌーズ（テスト環境だけの 1 分）→ もう一度鳴る（REAL_SNOOZE=1 の時だけ。約 2〜3 分） */
async function testRealSnooze(browser, base) {
  console.log('[Task10-R] 実際の時計で 鳴る → スヌーズ → もう一度鳴る');
  let at = new Date(Date.now() + 60000); at.setSeconds(0, 0);
  if (at - Date.now() < 20000) at = new Date(at.getTime() + 60000);
  const A = SNZ_ALARM('areal1', hm(at), Date.now() - 1000);
  const { ctx, page, errors, ev } = await openApp(browser, base, { device: 'iPhone 13', seed: { alarms: [A], settings: Object.assign({ snoozeMin: 1 }, SNZ_SEEN) } });
  const ms = at - Date.now();
  console.log('       (実際の時計で ' + Math.round(ms / 1000) + ' 秒待ちます：アラーム ' + hm(at) + ')');
  await waitRing(page, true, ms + 15000);
  ok(await isOpenEl(page, '#ring'), '実際の時計：時刻に #ring が開く（' + hm(at) + '）');
  await page.waitForFunction(() => (window.__yt || []).includes('play'), null, { timeout: 8000 }).catch(() => {});
  ok((await page.textContent('#rSnooze')) === '💤 スヌーズ（1分）', '  テスト環境ではスヌーズ 1 分');
  const t0 = Date.now();
  await page.click('#rSnooze'); await page.waitForTimeout(300);
  ok(!(await isOpenEl(page, '#ring')) && await page.evaluate(() => !!state.snooze), '  スヌーズで閉じる');
  console.log('       (スヌーズ 1 分を実際の時計で待ちます)');
  await waitRing(page, true, 90000);
  const dt = Math.round((Date.now() - t0) / 1000);
  ok(await isOpenEl(page, '#ring') && dt >= 59 && dt <= 75, '  実際の時計で約 60 秒後にもう一度鳴る（' + dt + ' 秒）', dt);
  await page.waitForTimeout(800);
  const y = await ytLog(page);
  ok(y.filter(x => /^load:/.test(x)).length === 1 && y.lastIndexOf('play') > y.lastIndexOf('pause'), '  同じプレーヤーで続きから再生', y);
  await flushEv(page);
  ok(ev.some(x => x.n === 'alarm_fire') && ev.some(x => x.n === 'snooze_tap') && ev.some(x => x.n === 'snooze_fire' && x.p.same === true), '  統計 alarm_fire → snooze_tap → snooze_fire { same:true }');
  ok(errors.length === 0, '実際の時計のスヌーズで pageerror 0 件', errors);
  await ctx.close();
}

/* SNS：アカウントへのリンクは置かない。about.html の「SNSで紹介しています」に、紹介した投稿を3件
   X は押すまで読み込まないカード。TikTok は埋め込みで「Video currently unavailable」になったため、リンクで TikTok のサイトを開くだけ（iframe は作らない） */
const SNS_POSTS = [
  { kind: 'tiktok', id: '7696157160216087829', where: 'sns_open_tiktok1', url: 'https://www.tiktok.com/@nagara_create7/video/7696157160216087829' },
  { kind: 'tiktok', id: '7694698606955203861', where: 'sns_open_tiktok2', url: 'https://www.tiktok.com/@nagara_create7/video/7694698606955203861' },
  { kind: 'x', id: '2110012194809430042', where: 'sns_play_x1', url: 'https://x.com/nagara_protein/status/2110012194809430042', src: 'https://platform.twitter.com/embed/Tweet.html?id=2110012194809430042&lang=ja' }
];
const SNS_HOST = /^https?:\/\/([^/]+\.)?(tiktok\.com|tiktokcdn\.com|tiktokv\.com|ttwstatic\.com|twitter\.com|twimg\.com|x\.com)(\/|$)/i;
function testSnsFiles() {
  console.log('[Task8] SNS：アカウントへのリンクなし・紹介した投稿のカード');
  const fs = require('fs');
  const files = ['about.html', 'goods.html', 'test/about.html', 'test/goods.html'].concat(fs.readdirSync(path.join(ROOT, 'guide')).filter(f => /\.html$/.test(f)).map(f => 'guide/' + f));
  for (const f of files) {
    const html = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const foot = (html.match(/<footer>[\s\S]*?<\/footer>/) || [''])[0];
    ok(foot.length > 0 && !/公式SNS/.test(foot) && !/tiktok\.com|x\.com\/|twitter\.com/i.test(foot), f + ' のフッターに SNS アカウントへのリンクがない');
    const rest = html.replace(/https:\/\/www\.tiktok\.com\/@[\w.]+\/video\/\d+/g, '').replace(/https:\/\/x\.com\/\w+\/status\/\d+/g, '');
    ok(!/tiktok\.com\/@/i.test(rest) && !/(\/\/|\.)(x|twitter)\.com\/(?!intent\/|embed\/Tweet\.html)\w/i.test(rest), f + ' に SNS アカウント（プロフィール）へのリンクがない（投稿へのリンクと「Xで共有」は除く）');
    ok(!/<script[^>]+(tiktok|twitter|x\.com)/i.test(html) && !/<(iframe|blockquote)[^>]+(tiktok|twitter|x\.com)/i.test(html) && !/embed\.js|widgets\.js/.test(html), f + ' に SNS の外部スクリプト・最初からの埋め込みがない');
    ok(!/tiktok\.com\/(player|embed)/i.test(html), f + ' に TikTok の埋め込みプレーヤー（player/v1・embed）の URL がない');
  }
  const pv = fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');
  const row = (pv.match(/<tr><td>紹介ページの SNS 投稿（TikTok・X）<\/td><td>[^<]*<\/td>/) || [''])[0];
  ok(/X の投稿は、「▶ ここで再生する」を押した時だけ X のプレーヤーを読み込み、IP アドレス・閲覧情報・Cookie 等が X に送られます（押すまでは送信しません）/.test(row), 'privacy.html の表に「紹介ページの SNS 投稿（TikTok・X）」の行（X は押した時だけ送信）', row);
  ok(/TikTok の投稿は紹介ページでは読み込まず、「TikTok で見る」のリンクを開いた時だけ TikTok のサイトで情報を扱います/.test(row), 'privacy.html：TikTok はリンクを開いた時だけ TikTok のサイトで扱う', row);
  ok(!/公式アカウント/.test(pv), 'privacy.html に「公式アカウント」の古い行がない');
  const about = fs.readFileSync(path.join(ROOT, 'about.html'), 'utf8');
  const sec = (about.match(/<section id="sns"[\s\S]*?<\/section>/) || [''])[0];
  ok(/SNSで[\s\S]{0,40}紹介[\s\S]{0,20}しています/.test(sec), 'about.html に「SNSで紹介しています」の章');
  ok(sec.includes('X の投稿は「▶ ここで再生する」を押した時だけ読み込みます。TikTok は TikTok のサイトで開きます。'), 'about.html の章の説明文（X は押した時だけ・TikTok はサイトで開く）');
  const order = ['id="how"', 'id="features"', 'id="sns"', 'id="faq"'].map(k => about.indexOf(k));
  ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), '「SNSで紹介しています」は使い方・できることの後、よくある質問の前', order);
  for (const p of SNS_POSTS) {
    const head = '<div class="snscard" data-sns="' + p.kind + '" data-id="' + p.id + '">';
    const at = sec.indexOf(head), next = at < 0 ? -1 : sec.indexOf('<div class="snscard"', at + head.length);
    const card = at < 0 ? '' : sec.slice(at, next < 0 ? sec.length : next);
    ok(!!card, '  ' + p.id + ' のカード（data-sns=' + p.kind + '）');
    if (p.kind === 'x') {
      ok(/<button type="button" class="play" data-cta="[^"]+">▶ ここで再生する<\/button>/.test(card) && card.includes('data-cta="' + p.where + '"'), '  ' + p.id + '：「▶ ここで再生する」ボタン（data-cta=' + p.where + '）');
      ok(card.includes('<a class="ext" href="' + p.url + '" target="_blank" rel="noopener"') && card.includes('>X で見る</a>'), '  ' + p.id + '：「X で見る」の普通のリンク（target=_blank rel=noopener）');
    } else {
      ok(card.includes('<span class="plat">TikTok</span>') && /<p class="cap">[^<]+<\/p>/.test(card), '  ' + p.id + '：TikTok の表示と説明文');
      ok(card.includes('<a class="open" href="' + p.url + '" target="_blank" rel="noopener" data-cta="' + p.where + '">▶ TikTok で見る</a>'), '  ' + p.id + '：大きい「▶ TikTok で見る」リンク（target=_blank rel=noopener data-cta=' + p.where + '）');
      ok(!/<button/.test(card) && !/class="play"/.test(card) && !/class="ext"/.test(card) && !/class="small"/.test(card) && (card.match(/<a /g) || []).length === 1, '  ' + p.id + '：再生ボタン・小さい説明・2つ目のリンクがない');
    }
  }
}
async function testSnsFacade(browser, base) {
  console.log('[Task8] SNS：読み込み時に TikTok・X に接続しない・X は押すと正しい iframe・TikTok はリンクで開くだけ');
  const STATS = 'https://stats.invalid/hp';
  const cfg = Object.assign({}, BASE_CFG, { backendUrl: 'https://prod.invalid/hp', testBackendUrl: STATS });
  for (const vw of [{ width: 360, height: 780 }, { width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    const { ctx, page, errors } = await newPage(browser, base, { config: cfg, viewport: vw });
    const sns = [], got = [];
    page.on('request', r => { if (SNS_HOST.test(r.url())) sns.push(r.url()); });
    await page.route('https://stats.invalid/**', route => { try { got.push(JSON.parse(route.request().postData() || 'null')); } catch (e) {} return route.fulfill({ status: 200, body: '' }); });
    // 実際の TikTok・X には接続しない（iframe・新しいタブの中身はテスト用の空ページ）
    const stub = route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>stub</title>' });
    await page.route(SNS_HOST, stub);
    await ctx.route(SNS_HOST, stub);
    await page.goto(base + '/about.html', { waitUntil: 'load' });
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(300);
    await page.locator('#sns').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const tag = vw.width + 'px';
    ok(sns.length === 0, tag + '：読み込み時（最後までスクロールしても）TikTok・X への通信 0 件', sns);
    ok(await page.$$eval('iframe', fs => fs.length) === 0 && await page.$$eval('.snscard', c => c.length) === 3, tag + '：カード 3 枚・iframe 0 個');
    const ov = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, wide: [...document.querySelectorAll('#sns *')].filter(e => e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5).map(e => e.className || e.tagName).slice(0, 5) }));
    ok(ov.sw <= ov.cw && ov.wide.length === 0, tag + '：横にはみ出さない', ov);
    if (vw.width < 800) {
      const xs = await page.$$eval('.snscard', c => c.map(e => Math.round(e.getBoundingClientRect().left)));
      const ys = await page.$$eval('.snscard', c => c.map(e => Math.round(e.getBoundingClientRect().top)));
      ok(xs.every(x => x === xs[0]) && ys[0] < ys[1] && ys[1] < ys[2], tag + '：カードは縦に並ぶ', { xs, ys });
    }
    for (let i = 0; i < SNS_POSTS.length; i++) {
      const p = SNS_POSTS[i];
      const card = page.locator('.snscard').nth(i);
      if (p.kind === 'tiktok') {
        const link = card.locator('a.open');
        ok(await card.locator('.play').count() === 0 && await link.count() === 1, tag + '：' + p.where + '：再生ボタンはなく「▶ TikTok で見る」リンクだけ');
        const at = await link.evaluate(a => ({ href: a.getAttribute('href'), target: a.target, rel: a.rel, text: a.textContent.trim(), vis: a.getBoundingClientRect().width > 0 }));
        ok(at.href === p.url && at.target === '_blank' && at.rel === 'noopener' && at.text === '▶ TikTok で見る' && at.vis, tag + '：  リンク先は投稿の URL（target=_blank rel=noopener）', at);
        const [pop] = await Promise.all([page.waitForEvent('popup', { timeout: 5000 }).catch(() => null), link.click()]);
        await page.waitForTimeout(250);
        ok(!!pop && pop.url() === p.url, tag + '：  押すと新しいタブで TikTok の投稿を開く', pop && pop.url());
        if (pop) await pop.close();
        ok(await page.$$eval('iframe', fs => fs.length) === 0 && await card.locator('a.open').count() === 1, tag + '：  押しても iframe は作らない（カードはそのまま）');
      } else {
        await card.locator('.play').click();
        await page.waitForTimeout(250);
        const src = await card.locator('iframe').getAttribute('src').catch(() => null);
        ok(!!src && src.startsWith(p.src) && /[?&]lang=ja(&|$)/.test(src), tag + '：' + p.where + ' を押すと iframe ' + p.src, src);
        ok(await card.locator('.play').count() === 0 && await page.$$eval('iframe', fs => fs.length) === 1, tag + '：  押したカードだけ iframe に置きかわる');
        const h = await card.locator('iframe').evaluate(e => Math.round(e.getBoundingClientRect().height));
        ok(h >= 400, tag + '：  X の iframe に高さがある', h);
      }
    }
    const xp = SNS_POSTS.find(p => p.kind === 'x');
    ok(sns.length >= 1 && sns.every(u => u.startsWith(xp.src)), tag + '：このページからの通信は押した X の投稿のプレーヤーだけ（TikTok への通信 0 件）', sns);
    await page.waitForTimeout(300);
    const where = got.filter(b => b && b.e).map(b => b.e[0]).filter(e => e.n === 'hp_cta').map(e => e.p.where);
    ok(SNS_POSTS.every(p => where.includes(p.where)), tag + '：統計 hp_cta { where: sns_open_tiktok… / sns_play_x1 } を送る', where);
    const ov2 = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
    ok(ov2, tag + '：再生後も横にはみ出さない');
    ok(errors.length === 0, tag + '：about.html（SNS）で pageerror 0 件', errors);
    await ctx.close();
  }
}

/* goods.html が参照する img/ 以下の画像が実在するか（別作業で作成中のため最後に確認） */
function testGoodsImages() {
  console.log('[Task5] goods.html の画像ファイル');
  const fs = require('fs');
  for (const f of ['goods.html', 'test/goods.html']) {
    const html = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const srcs = [...html.matchAll(/<img [^>]*src="([^"]+)"/g)].map(m => m[1]).filter(s => /^\/?img\//.test(s));
    ok(srcs.length > 0, f + ' が img/ の画像を参照している', srcs.length);
    const missing = srcs.filter(s => !fs.existsSync(path.join(ROOT, s.replace(/^\//, ''))));
    ok(missing.length === 0, f + ' が参照する img/ の画像がすべて存在する', missing);
  }
}

(async () => {
  const { proc, base } = await startServer();
  const browser = await chromium.launch();
  try {
    await testIndexTip(browser, base);
    await testGoods(browser, base);
    await testPolicyAbout(browser, base);
    await testAppBoot(browser, base);
    await testHpStats(browser, base);
    await testGuides(browser, base);
    await testChLink(browser, base);
    await testActivation(browser, base);
    await testChSearch(browser, base);
    await testSnooze(browser, base);
    await testAwakeChime(browser, base);
    if (process.env.REAL_SNOOZE === '1') await testRealSnooze(browser, base);
    await testSnsFacade(browser, base);
    testSnsFiles();
    testGoodsImages();
  } catch (e) {
    failed++; console.log('  FAIL 例外: ' + (e && e.stack || e));
  } finally {
    await browser.close();
    proc.kill();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
