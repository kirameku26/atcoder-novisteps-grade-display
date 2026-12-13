// ==UserScript==
// @name         atcoder-novisteps-grade-display
// @namespace    atcoder-novisteps-grade-display
// @version      1.0.0
// @description  Display AtCoder NoviSteps grades, voting and progress with configurable spoiler protection.
// @description:ja AtCoderの問題・提出・解説にNoviStepsのグレードを表示します。
// @match        https://atcoder.jp/contests/*
// @match        https://atcoder.jp/settings*
// @match        https://atcoder-novisteps.vercel.app/*
// @noframes
// @grant        GM_openInTab
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_deleteValue
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @connect      atcoder-novisteps.vercel.app
// @run-at       document-idle
// @license      MIT
// ==/UserScript==

(() => {
  'use strict';

  // The public vote list includes aggregate vote counts as well as official grades.
  const URL_DATA = 'https://atcoder-novisteps.vercel.app/votes/__data.json?x-sveltekit-invalidated=01';
  const CACHE = 'novisteps-grades-v2';
  const LEGACY_CACHE = 'novisteps-grades-v1';
  const BASE = 'https://atcoder-novisteps.vercel.app';
  const SETTINGS = 'novisteps-display-settings-v2';
  const ATTEMPT = 'novisteps-next-request-v1';
  const SERVER_BACKOFF = 'novisteps-server-backoff-v1';
  const LAST_REQUEST = 'novisteps-last-request-v1';
  const MANUAL_INTERVAL = 60000;
  const PRIVATE_BACKOFF = 'novisteps-private-vote-backoff-v1';
  const DAY = 86400000;
  const VALID = /^(?:Q(?:[1-9]|1[01])|D[1-6]|PENDING)$/;
  const CLASS = 'novisteps-grade-display';

  // Only resolve the fields we need from the SvelteKit/devalue reference table.
  // No evaluation of downloaded code, and no dependency on a CDN.
  function extractGrades(body) {
    const payload = JSON.parse(body.trim().split(/\r?\n/, 1)[0]);
    for (const node of payload.nodes ?? []) {
      if (node?.type !== 'data') continue;
      const table = node.data;
      if (!Array.isArray(table) || !table[0] || typeof table[0] !== 'object') continue;
      const deref = index => Number.isInteger(index) && index >= 0 && index < table.length ? table[index] : undefined;
      // /votes returns one task row with the official grade, estimatedGrade,
      // and voteTotal. Unlike a statistics row, voteTotal proves votes exist.
      const rows = deref(table[0].tasks);
      if (!Array.isArray(rows)) continue;
      const grades = Object.create(null);
      const contests = Object.create(null);
      const provisional = Object.create(null);
      const medians = Object.create(null);
      const voteTotals = Object.create(null);
      for (const ref of rows) {
        const row = deref(ref);
        if (!row || typeof row !== 'object') continue;
        const id = deref(row.task_id);
        const grade = deref(row.grade);
        if (typeof id !== 'string' || !/^[\w-]+$/.test(id) || typeof grade !== 'string' || !VALID.test(grade)) continue;
        grades[id] = grade;
        const contest = deref(row.contest_id);
        const title = deref(row.title);
        const index = deref(row.task_table_index);
        if (typeof contest === 'string' && /^[\w-]+$/.test(contest) && typeof title === 'string') {
          (contests[contest] ??= []).push({ id, title, index: typeof index === 'string' ? index : '' });
        }
        const total = deref(row.voteTotal);
        const median = deref(row.estimatedGrade);
        if (Number.isSafeInteger(total) && total >= 0) voteTotals[id] = total;
        if (Number.isSafeInteger(total) && total > 0 && isRank(median)) {
          medians[id] = median;
          if (grade === 'PENDING') provisional[id] = median;
        }
      }
      if (Object.keys(grades).length && Object.values(grades).some(g => g !== 'PENDING')) {
        return { grades: { ...grades }, provisional: { ...provisional }, medians: { ...medians }, contests: { ...contests }, voteTotals: { ...voteTotals } };
      }
    }
    throw new Error('NoviSteps data format changed or contained no valid grades.');
  }

  function requestGrades() {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url: URL_DATA, anonymous: true, timeout: 30000, nocache:true, headers:{'Cache-Control':'no-cache'},
        onload(response) {
          if (response.status !== 200) {
            const error = new Error(`NoviSteps returned HTTP ${response.status}`);
            if (response.status === 429 || response.status === 503) {
              const retry = response.responseHeaders?.match(/^retry-after:\s*(.+)$/im)?.[1]?.trim();
              const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry ?? '') - Date.now();
              const until = Date.now() + Math.max(DAY, Number.isFinite(delay) ? delay : 0);
              GM_setValue(SERVER_BACKOFF, until);
              GM_setValue(ATTEMPT, until);
            }
            reject(error);
            return;
          }
          try { resolve(extractGrades(response.responseText)); } catch (error) { reject(error); }
        },
        onerror: () => reject(new Error('NoviSteps network error')),
        ontimeout: () => reject(new Error('NoviSteps request timed out')),
        onabort: () => reject(new Error('NoviSteps request aborted')),
      });
    });
  }

  function readCache() {
    const data = GM_getValue(CACHE, null) ?? GM_getValue(LEGACY_CACHE, null);
    return data && typeof data.savedAt === 'number' && data.grades && typeof data.grades === 'object' ? data : null;
  }

  let inFlight = null;
  function refreshBlock(force, now = Date.now()) {
    const legacy = GM_getValue(ATTEMPT, 0);
    // Older releases stored both automatic cooldown and server backoff here.
    // Preserve long legacy backoff; never override a recorded server limit.
    const server = Math.max(GM_getValue(SERVER_BACKOFF, 0), legacy > now + 3600000 ? legacy : 0);
    if (server > now) return server;
    if (!force) return legacy > now ? legacy : 0;
    const last = GM_getValue(LAST_REQUEST, 0);
    if (!last && legacy > now && (!readCache() || readCache().savedAt < legacy - 3600000)) return legacy;
    const next = last + MANUAL_INTERVAL;
    return next > now ? next : 0;
  }
  async function refresh(force = false) {
    const cached = readCache();
    const now = Date.now();
    if (!force && cached && now - cached.savedAt < DAY && cached.voteTotals && typeof cached.voteTotals === 'object') return cached;
    if (inFlight) return force ? inFlight : inFlight.catch(()=>cached);
    const blockedUntil = refreshBlock(force, now);
    if (blockedUntil) {
      if (force) throw Object.assign(new Error('Cooldown'), { blockedUntil });
      return cached;
    }
    GM_setValue(LAST_REQUEST, now);
    GM_setValue(ATTEMPT, now + MANUAL_INTERVAL);
    inFlight = (async () => {
      try {
        const result = await requestGrades();
        const updated = { savedAt: Date.now(), ...result };
        GM_setValue(CACHE, updated);
        return updated;
      } catch (error) {
        console.warn('[NoviSteps Grade Display]', error);
        throw error;
      } finally { inFlight = null; }
    })();
    return force ? inFlight : inFlight.catch(()=>cached);
  }

  function taskId(url) {
    try {
      const parsed = new URL(url, location.origin);
      if (parsed.origin !== location.origin) return null;
      return parsed.pathname.match(/^\/contests\/[^/]+\/tasks\/([\w-]+)\/?$/)?.[1] ?? null;
    } catch { return null; }
  }

  function gradeLabel(grade) {
    return grade === 'PENDING' ? '−' : `${grade.slice(1)}${grade[0]}`;
  }

  // Palette from NoviSteps src/app.css and GradeLabel.svelte (main).
  // https://github.com/AtCoder-NoviSteps/AtCoderNoviSteps/blob/main/src/app.css
  const COLORS = Object.freeze({
    PENDING: '#e5e7eb', Q11: '#e4e3e3', Q10: '#e4dfdc', Q9: '#dde3dc',
    Q8: '#dde7e7', Q7: '#dddceb', Q6: '#e8e7dc', Q5: '#dda0dd',
    Q4: '#da70d6', Q3: '#9370db', Q2: '#7f6000', Q1: '#01fb02',
    D1: '#72c6ef', D2: '#002eff', D3: '#ffff02', D4: '#ff9900',
    D5: '#ff1000', D6: '#432414',
  });
  const WHITE = new Set(['Q4', 'Q3', 'Q2', 'D2', 'D4', 'D5', 'D6']);
  const DEFAULTS = { provisional: true, relative: true, neutral: true, vote: true, progress: true, spoiler: false };
  function readSettings() {
    const raw = GM_getValue(SETTINGS, {}) || {};
    const result = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) {
      if (typeof DEFAULTS[key] === 'boolean' && typeof raw[key] === 'boolean') result[key] = raw[key];
    }
    // Preserve the previous visibility preference when upgrading from v0.11 or older.
    if (typeof raw.neutral !== 'boolean' && typeof raw.relative === 'boolean') result.neutral = raw.relative;
    // Migrate legacy modes without unexpectedly revealing a previously hidden grade.
    if (raw.spoiler === 'click' || raw.spoiler === 'never') result.spoiler = true;
    return result;
  }
  const settings = readSettings();
  function normalizeLanguage(value) {
    const lang = String(value ?? '').trim().replace(/^['"]|['"]$/g, '').toLowerCase().replace(/_/g, '-');
    if (/^(ja|en)(?:-|$)/.test(lang)) return lang.slice(0, 2);
    return null;
  }
  function atCoderLanguage() {
    const explicit = normalizeLanguage(new URLSearchParams(location.search).get('lang'));
    if (explicit) return explicit;
    // The rendered AtCoder language is authoritative when a cookie is stale.
    const limit = [...document.querySelectorAll('#main-container p')].find(p => /メモリ制限|Memory Limit/i.test(p.textContent));
    if (limit && /メモリ制限/.test(limit.textContent)) return 'ja';
    if (limit && /Memory Limit/i.test(limit.textContent)) return 'en';
    const nav = document.querySelector('#contest-nav-tabs');
    if (nav && /提出結果|順位表|コードテスト/.test(nav.textContent)) return 'ja';
    if (nav && /Standings|Submissions|Code Test/.test(nav.textContent)) return 'en';
    const globalNav = document.querySelector('.navbar, #navbar');
    const currentLanguage = [...(globalNav?.querySelectorAll('a.dropdown-toggle') ?? [])].find(a => /日本語|English/.test(a.textContent));
    if (currentLanguage) return /日本語/.test(currentLanguage.textContent) ? 'ja' : 'en';
    try {
      for (const cookie of document.cookie.split(';')) {
        const [name, ...parts] = cookie.trim().split('=');
        if (name !== 'language') continue;
        const value = normalizeLanguage(decodeURIComponent(parts.join('=')));
        if (value) return value;
      }
    } catch { /* Cookie may be inaccessible. */ }
    return normalizeLanguage(document.documentElement.lang)
      ?? normalizeLanguage(navigator.language) ?? 'en';
  }
  const language = atCoderLanguage();
  const ja = language === 'ja';
  const tr = (jp, en) => ja ? jp : en;
  const WRAP = 'novisteps-grade-wrapper';
  // Match the upstream two-layer GradeLabel and compact contest-table variant.
  // The AtCoder layout uses its own font stack; all dimensions below are scoped.
  const STYLE = `
/* AtCoder-style settings layout; isolated from the host site's own forms. */
#novisteps-settings{margin:32px 0 24px}
#novisteps-settings .novisteps-settings-heading{font-size:30px;font-weight:500;line-height:1.1;margin:20px 0 24px;padding-bottom:16px;border-bottom:1px solid #8883}
#novisteps-settings .novisteps-settings-row{display:grid;grid-template-columns:minmax(0,25%) minmax(0,1fr);gap:0;align-items:start;margin:0 0 18px}
#novisteps-settings .novisteps-settings-label{text-align:right;font-weight:700;padding:6px 24px 0 0;margin:0;line-height:1.5;overflow-wrap:anywhere}
#novisteps-settings .novisteps-settings-fields{box-sizing:border-box;min-width:0;padding:0 15px 0 7.5px;max-width:720px}
#novisteps-settings .novisteps-settings-choice{display:flex;align-items:flex-start;gap:7px;font-weight:400;margin:0;padding:6px 0;cursor:pointer;line-height:1.5}
#novisteps-settings .novisteps-settings-choice input{position:static;flex:none;margin:4px 0 0;width:auto;height:auto}
#novisteps-settings .novisteps-settings-choice span{min-width:0;overflow-wrap:anywhere}
#novisteps-settings .novisteps-settings-status:empty{display:none}
#novisteps-settings .novisteps-settings-status{margin:8px 0 0;overflow-wrap:anywhere}
#novisteps-settings .novisteps-settings-info{margin:0 0 10px;padding-top:6px;line-height:1.5}
#novisteps-settings .novisteps-settings-help{margin:8px 0 0;line-height:1.5}
@media(max-width:767px){#novisteps-settings .novisteps-settings-row{grid-template-columns:minmax(0,1fr);gap:5px}#novisteps-settings .novisteps-settings-label{text-align:left;padding:0}#novisteps-settings .novisteps-settings-fields{padding:0}#novisteps-settings .novisteps-settings-heading{font-size:24px;overflow-wrap:anywhere}}

.${WRAP}{white-space:nowrap}
.${WRAP}.${CLASS}-limits-label{white-space:normal;overflow-wrap:anywhere}
.${WRAP}-inline{margin-left:.45em}
.${WRAP}-after{margin-left:.45em;margin-right:.15em}
.${WRAP}-after .${CLASS}-anchor:has(.${CLASS}-relative){margin-right:6px}
.${CLASS}-group{display:inline-flex;align-items:center;gap:4px;vertical-align:middle;white-space:nowrap;line-height:normal;font-weight:400;letter-spacing:normal;font-family:ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.${CLASS}-anchor{display:inline-block;position:relative;flex-shrink:0;isolation:isolate;overflow:visible;box-sizing:border-box}
.${CLASS}{display:block;box-sizing:content-box;width:max-content;border:2px solid #fff;border-radius:8px;background:transparent;padding:0;line-height:normal;text-align:center;font-weight:400;text-decoration:none;white-space:nowrap}
.${CLASS}-face{display:block;box-sizing:border-box;width:40px;padding:4px;border-radius:6px;font-size:14px;line-height:20px;text-align:center;font-weight:400;letter-spacing:normal}
@media(max-width:479px){.${CLASS}-face{width:32px}}
.${CLASS}-compact .${CLASS}-face{width:28px;padding:1px;line-height:20px}
/* Use normal flow unless the measured empty space can safely hold a badge. */
.${CLASS}-task-slot{display:inline-block;position:relative;vertical-align:middle;white-space:nowrap;margin:0;padding:0;overflow:visible;line-height:0;font-size:0}
.${CLASS}-task-slot>.${WRAP}{position:static;display:inline-flex;vertical-align:middle;margin:0 5px 0 4px;gap:2px;white-space:nowrap}
/* Only wrap a link when a zero-width overlay cannot fit. In probe mode the
   wrapper contributes no box; in flow mode the title and grade are one unit. */
.${CLASS}-task-pair{display:contents}
.${CLASS}-task-pair[data-layout="flow"]{display:inline-flex;align-items:center;vertical-align:middle;max-width:100%;min-width:0;white-space:normal}
.${CLASS}-task-pair[data-layout="flow"]>a{flex:0 1 auto;min-width:0;max-width:100%;white-space:normal;overflow-wrap:anywhere}
.${CLASS}-task-pair[data-layout="flow"]>.${CLASS}-task-slot{flex:0 0 auto}

.${CLASS}-task-slot[data-layout="probe"],.${CLASS}-task-slot[data-layout="overlay"]{vertical-align:baseline;width:0;height:0}
.${CLASS}-task-slot:is([data-layout="probe"],[data-layout="overlay"])>.${WRAP}{position:absolute;left:4px;top:var(--novisteps-text-center,-7px);transform:translateY(-50%);margin:0}
.${CLASS}-task-slot[data-layout="probe"]>.${WRAP}{visibility:hidden}
.${CLASS}-task-slot .${CLASS}-face{width:27px;padding:0 1px;line-height:16px;font-size:12px;border-radius:4px}
.${CLASS}-task-slot .${CLASS},.${CLASS}-task-slot button.${CLASS}.${CLASS}-trigger{border-width:1px;border-radius:5px;min-width:0}
.${CLASS}-task-slot .${CLASS}-flask{width:11px;height:11px}
.${CLASS}-task-slot .${CLASS}-relative{top:-4px;right:-4px;font-size:8px;padding:1px 2px}
.${CLASS}-large .${CLASS}-face{width:38px;padding:2px;line-height:24px;font-size:17px}
.${CLASS}-heading{margin-left:.12em;margin-right:.18em}
.${CLASS}-heading .${CLASS}-face{width:38px;padding:2px;line-height:24px;font-size:17px}
.${CLASS}-limits .${CLASS}-face{width:28px;padding:1px;line-height:19px;font-size:14px}
.${CLASS}-dropdown .${CLASS}-face{width:24px;padding:0 1px;line-height:17px;font-size:12px;border-radius:4px}
.${CLASS}-dropdown .${CLASS},.${CLASS}-dropdown button.${CLASS}.${CLASS}-trigger{border-width:1px;border-radius:5px;min-width:0}
.${CLASS}-dropdown{gap:2px;flex:0 0 auto;vertical-align:middle}
.${CLASS}-dropdown .${CLASS}-flask{width:11px;height:11px}
.${CLASS}-dropdown .${CLASS}-relative{top:-3px;right:-4px;font-size:8px;padding:1px 2px}
.${WRAP}-after.${CLASS}-dropdown .${CLASS}-anchor:has(.${CLASS}-relative){margin-right:4px}
button.${CLASS}.${CLASS}-trigger{appearance:none;display:block;box-sizing:content-box;width:max-content;min-width:0;padding:0;border:2px solid #fff;border-radius:8px;line-height:normal;background:transparent;cursor:pointer}
button.${CLASS}.${CLASS}-trigger[data-grade="D6"]{border-color:#e38a66}
.${CLASS}-trigger:focus-visible{outline:2px solid #337ab7;outline-offset:2px}
.${CLASS}-trigger:hover .${CLASS}-face{filter:brightness(.93)}
.${CLASS}-menu-row{display:flex!important;align-items:center;min-width:0;width:100%;max-width:100%;box-sizing:border-box}
.${CLASS}-menu-row>a{flex:0 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding-right:2px!important}
.${CLASS}-menu-row>.${WRAP}{margin:0 8px 0 2px;flex-shrink:0;max-width:100%}
.${CLASS}-menu-link{display:inline-block!important;width:auto!important;max-width:calc(100% - 48px);overflow:hidden;text-overflow:ellipsis;vertical-align:middle}
.${CLASS}-popover{position:fixed;z-index:2147483646;box-sizing:border-box;width:min(420px,calc(100vw - 16px));max-height:calc(100vh - 16px);overflow:auto;background:#fff;color:#333;border:1px solid #aaa;border-radius:7px;padding:12px;box-shadow:0 4px 18px #0003;font:14px/1.45 system-ui,sans-serif;white-space:normal;text-align:left}
.${CLASS}-popover h4{font-size:14px;margin:0 0 8px;font-weight:600}
.${CLASS}-close{appearance:none;border:0;background:transparent;color:#d0d0d0;font:400 30px/1 Arial,sans-serif;padding:0 2px;min-width:0;min-height:0;cursor:pointer;box-shadow:none}
.${CLASS}-close:hover{color:#bdbdbd;background:transparent}
.${CLASS}-close:focus-visible{outline:2px solid #337ab7;outline-offset:2px;border-radius:3px}
.${CLASS}-popover hr{margin:10px 0}
.${CLASS}-popover .${CLASS}-progress{margin:0;gap:6px}
.${CLASS}-popover .${CLASS}-progress a{display:block;width:100%}
.${CLASS}-popover [role=status]{display:block;width:100%;overflow-wrap:anywhere}
.${CLASS}-popover button,.${CLASS}-popover select{font-size:13px}
.${CLASS}-distribution{margin:12px 0;border-top:1px solid #8885;padding-top:10px}
.${CLASS}-distribution svg{display:block;width:100%;max-width:235px;height:auto;margin:0 auto}
.${CLASS}-distribution-legend{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:4px 8px;font-size:12px;margin-top:5px}
.${CLASS}-distribution-item{display:flex;align-items:center;gap:5px}
.${CLASS}-distribution-swatch{display:inline-block;width:12px;height:12px;border-radius:3px;flex:none;border:1px solid #8885}
/* Upstream voteForm: separate Q/D rows, w-12, py-1.5, text-sm, font-medium. */
.${CLASS}-popover .${CLASS}-vote-grid{display:flex;flex-direction:column;gap:8px;margin:8px 0}
.${CLASS}-popover .${CLASS}-vote-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.${CLASS}-popover .${CLASS}-vote-grid button{appearance:none;box-sizing:border-box;flex:0 0 48px;width:48px;min-width:0;max-width:100%;padding:6px 0;border:1px solid transparent;border-radius:6px;font:500 14px/20px ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;text-align:center;cursor:pointer;opacity:.8;transition:opacity .15s}
.${CLASS}-popover .${CLASS}-vote-grid button:hover:not(:disabled){opacity:1}
.${CLASS}-popover .${CLASS}-vote-grid button[aria-pressed="true"]{opacity:1;outline:2px solid #4b5563;outline-offset:1px}
.${CLASS}-popover .${CLASS}-vote-grid button:focus-visible{opacity:1;outline:2px solid #337ab7;outline-offset:2px}
.${CLASS}-popover .${CLASS}-vote-grid button:disabled{cursor:not-allowed;opacity:.45}
.${CLASS}-popover .${CLASS}-vote-grid button[data-grade="D6"]{background-image:linear-gradient(to bottom right,#432414,rgb(120,113,108),rgb(217,119,6));font-weight:700;box-shadow:inset 0 1px 3px #78350fcc,0 2px 5px #78350f66,0 0 0 2px #fcd34d80}
:is(html.dark,body.dark,[data-theme="dark"]) .${CLASS}-popover .${CLASS}-vote-grid button[aria-pressed="true"]{outline-color:#d1d5db}
:is(html.dark,body.dark,[data-theme="dark"]) .${CLASS}-popover{background:#202124;color:#eee;border-color:#666}
.${CLASS}-compact .${CLASS}{border-radius:8px}
.${CLASS}-progress{display:flex;align-items:center;gap:.4em;margin:6px 0 10px;flex-wrap:wrap;white-space:normal;vertical-align:middle}
.${CLASS}-progress-inline{margin:4px 0 10px;font-size:14px;box-sizing:border-box;min-width:0;max-width:100%;contain:inline-size}
.${CLASS}-progress-inline [role="status"]{overflow-wrap:anywhere}
.${CLASS}-progress-caption{font-weight:400;margin:0;cursor:default;flex:0 1 auto;min-width:0;max-width:100%;overflow-wrap:anywhere}
.${CLASS}-progress-actions{display:inline-flex;align-items:center;gap:4px;flex:0 1 auto;min-width:0;max-width:100%;flex-wrap:wrap}
.${CLASS}-progress-actions button{flex:0 0 auto;box-sizing:border-box;min-height:24px;white-space:nowrap;padding:2px 7px;border:1px solid #2e6da4;border-radius:3px;background:#337ab7;color:#fff;font:inherit;font-size:12px;line-height:1.4;cursor:pointer;box-shadow:none;background-image:none}
.${CLASS}-progress-actions button:hover:not(:disabled){background:#286090}
.${CLASS}-progress-actions button:disabled{opacity:.5;cursor:default}
.${CLASS}-progress-actions button:focus-visible{outline:2px solid #337ab7;outline-offset:2px}
/* A dedicated status picker avoids global/native select styling and handlers. */
.${CLASS}-progress-picker{position:relative;display:inline-flex;flex:0 0 auto;max-width:100%;vertical-align:middle}
.${CLASS}-progress .${CLASS}-progress-trigger{appearance:none;display:inline-flex;align-items:center;gap:7px;box-sizing:border-box;min-width:0;width:max-content;max-width:none;min-height:24px;padding:2px 7px;border:1px solid #aaa;border-radius:3px;font:inherit;font-size:13px;line-height:1.4;white-space:nowrap;text-overflow:clip;overflow:visible;box-shadow:none;cursor:pointer;background-image:none}
.${CLASS}-progress-trigger::after{content:"";display:block;width:0;height:0;border-left:4px solid transparent;border-right:4px solid transparent;border-top:5px solid currentColor;flex:none}
.${CLASS}-progress .${CLASS}-progress-trigger:disabled{opacity:.8;cursor:default}
.${CLASS}-progress .${CLASS}-progress-trigger:not(:disabled):hover{filter:brightness(.96)}
.${CLASS}-progress .${CLASS}-progress-options{position:absolute;top:calc(100% + 3px);left:0;z-index:1000;min-width:100%;width:max-content;display:grid;gap:3px;padding:4px;background:#fff;border:1px solid #aaa;border-radius:5px;box-shadow:0 3px 10px #0003}
.${CLASS}-progress .${CLASS}-progress-options[hidden]{display:none!important}
.${CLASS}-progress .${CLASS}-progress-option{appearance:none;display:flex;align-items:center;justify-content:space-between;gap:10px;white-space:nowrap;padding:4px 8px;min-height:26px;border:1px solid #aaa;border-radius:3px;font:inherit;font-size:13px;line-height:1.4;text-align:left;cursor:pointer;box-shadow:none}
.${CLASS}-progress .${CLASS}-progress-option[aria-checked="true"]::after{content:"✓"}
.${CLASS}-progress .${CLASS}-progress-option:hover{filter:brightness(.94)}
:is(html.dark,body.dark,[data-theme="dark"]) .${CLASS}-progress .${CLASS}-progress-options{background:#202124;border-color:#666}
.${CLASS}-progress .${CLASS}-progress-apply:not(:disabled){opacity:1;background:#337ab7;color:#fff;cursor:pointer}
.${CLASS}-progress .${CLASS}-progress-apply:not(:disabled):hover{background:#286090}
.${CLASS}-progress :is(.${CLASS}-progress-revert,.${CLASS}-progress-retry){background:#fff;color:#333;border-color:#aaa}
.${CLASS}-progress :is(.${CLASS}-progress-revert,.${CLASS}-progress-retry):hover:not(:disabled){background:#eee}
:is(html.dark,body.dark,[data-theme="dark"]) .${CLASS}-progress :is(.${CLASS}-progress-revert,.${CLASS}-progress-retry){background:#333;color:#eee;border-color:#777}
:is(html.dark,body.dark,[data-theme="dark"]) .${CLASS}-progress :is(.${CLASS}-progress-revert,.${CLASS}-progress-retry):hover:not(:disabled){background:#444}
.${CLASS}-progress [role="status"]{font-size:.85em;flex:0 0 100%;min-width:0;overflow-wrap:anywhere}
.${CLASS}-progress-actions button[hidden]{display:none!important}
.${CLASS}-progress [role="status"]:empty{display:none}
.${CLASS}-progress-state{border-radius:3px;padding:2px 6px;font-size:.85em;line-height:1.4;font-weight:normal;display:inline-block;border:1px solid #aaa}
.${CLASS}[data-grade="D6"]{border-color:#e38a66}
.${CLASS}[data-grade="D6"] .${CLASS}-face{font-weight:700;background-image:linear-gradient(to bottom right,#432414,rgb(120,113,108),rgb(217,119,6));box-shadow:inset 0 2px 4px 0 rgb(120 53 15 / .8),0 0 0 2px rgb(252 211 77 / .5),0 4px 6px -1px rgb(120 53 15 / .8);filter:drop-shadow(0 1px 2px rgb(0 0 0 / .1))}
button.${CLASS}{display:inline-block;box-sizing:border-box;min-width:28px;border:1px solid #999;border-radius:4px;padding:2px 6px;font:inherit;cursor:pointer;background:transparent;color:inherit}
.${CLASS}-flask{display:block;width:14px;height:14px;flex-shrink:0;color:#9ca3af}
.${CLASS}-relative{position:absolute;top:-8px;right:-8px;z-index:1;box-sizing:border-box;border-radius:9999px;padding:1px 4px;color:#fff;font-size:10.4px;font-weight:700;line-height:1;box-shadow:0 1px 2px rgb(0 0 0 / .1);white-space:nowrap}
.${CLASS}-relative[data-direction="easy"]{background:#38bdf8;background:oklch(74.6% .16 232.661)}
.${CLASS}-relative[data-direction="normal"]{background:#4ade80;background:oklch(79.2% .209 151.711)}
.${CLASS}-relative[data-direction="hard"]{background:#fb923c;background:oklch(75% .183 55.934)}
:is(html.dark,body.dark,[data-theme="dark"]) .${CLASS}-flask{color:#6b7280}
:is(html.dark,body.dark,[data-theme="dark"]) .${CLASS}-relative[data-direction="easy"]{background:#0ea5e9;background:oklch(68.5% .169 237.323)}
:is(html.dark,body.dark,[data-theme="dark"]) .${CLASS}-relative[data-direction="normal"]{background:#22c55e;background:oklch(72.3% .219 149.579)}
:is(html.dark,body.dark,[data-theme="dark"]) .${CLASS}-relative[data-direction="hard"]{background:#f97316;background:oklch(70.5% .213 47.604)}
.${CLASS}-vote{font-size:.85em;margin-left:.65em}
.${CLASS}-panel{white-space:normal;margin:.5em 0;padding:.65em;border:1px solid #999;border-radius:4px}
.${CLASS}-panel a,.${CLASS}-panel button{margin-right:.5em}
#novisteps-settings .novisteps-settings-choice input[type="checkbox"]{cursor:pointer}`;

  function gradeFor(data, id, prefs = settings) {
    if (!id) return null;
    if (!Object.hasOwn(data.grades, id)) return {grade:'PENDING',provisional:false,unlisted:true};
    const grade = data.grades[id];
    if (typeof grade !== 'string' || !VALID.test(grade)) return null;
    if (grade !== 'PENDING') {
      const median = data.medians?.[id];
      const total = data.voteTotals && Object.hasOwn(data.voteTotals, id) ? data.voteTotals[id] : undefined;
      // A matching median is not proof of votes. In old/partial caches the
      // count may be unknown, so do not display neutral in that case either.
      const hasVotes = Number.isSafeInteger(total) && total > 0;
      const showMedian = isRank(median) && (median === grade
        ? hasVotes && prefs.neutral
        : (total === undefined || hasVotes) && prefs.relative);
      return { grade, provisional: false, median: showMedian ? median : null };
    }
    const estimate = data.provisional?.[id];
    if (prefs.provisional && typeof estimate === 'string' && estimate !== 'PENDING' && VALID.test(estimate)) return { grade: estimate, provisional: true };
    return { grade, provisional: false };
  }

  const ORDER = ['Q11','Q10','Q9','Q8','Q7','Q6','Q5','Q4','Q3','Q2','Q1','D1','D2','D3','D4','D5','D6'];
  function isRank(grade) { return typeof grade === 'string' && VALID.test(grade) && grade !== 'PENDING'; }
  function relativeGrade(official, median) {
    if (!isRank(official) || !isRank(median)) return null;
    const diff = ORDER.indexOf(median) - ORDER.indexOf(official);
    return { label: diff <= -2 ? '--' : diff === -1 ? '-' : diff === 0 ? '±0' : diff === 1 ? '+' : '++',
      direction: diff < 0 ? 'easy' : diff > 0 ? 'hard' : 'normal', diff };
  }
  function flask() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', `${CLASS}-flask`);
    for (const [k,v] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'2','stroke-linecap':'round','stroke-linejoin':'round',role:'img','aria-label':tr('投票に基づく暫定グレード','Provisional grade based on votes')})) svg.setAttribute(k,v);
    const title = document.createElementNS(ns,'title'); title.textContent = tr('非公式グレード（投票に基づく）','Unofficial grade (based on votes)'); svg.append(title);
    // A conical flask outline, matching the reference icon's visual language.
    for (const d of ['M10 2v7.31','M14 9.3V2','M8.5 2h7','M14 9.3l5.8 9.6a2 2 0 0 1-1.71 3.1H5.91a2 2 0 0 1-1.71-3.1L10 9.3','M7 16h10']) {
      const path = document.createElementNS(ns,'path'); path.setAttribute('d',d); svg.append(path);
    }
    return svg;
  }
  function badge(info, savedAt, compact = page !== 'problem', id = null, large = false) {
    const { grade, provisional } = info;
    const wrapper = document.createElement('span');
    wrapper.className = `${WRAP} ${CLASS}-group${compact ? ` ${CLASS}-compact` : ''}${large ? ` ${CLASS}-large` : ''}`;
    const show = () => {
      const anchor = document.createElement('span');
      anchor.className = `${CLASS}-anchor`;
      const interactive = id && !info.unlisted && (settings.vote || settings.progress);
      const span = document.createElement(interactive ? 'button' : 'span');
      span.className = CLASS + (interactive ? ` ${CLASS}-trigger` : '');
      if (interactive) {
        span.type = 'button'; span.setAttribute('aria-haspopup','dialog'); span.setAttribute('aria-expanded','false');
        span.setAttribute('aria-label', `${gradeLabel(grade)} — ${tr('NoviStepsの挑戦状況・投票','NoviSteps progress and voting')}`);
        span.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); openGradeMenu(span,id); });
      }
      span.dataset.grade = grade;
      span.dataset.provisional = String(provisional);
      const face = document.createElement('span');
      face.className = `${CLASS}-face`;
      face.textContent = gradeLabel(grade);
      if (grade === 'PENDING') { face.title = info.unresolved ? tr('グレード情報なし（問題ID未確認）','No grade information (task ID unconfirmed)') : info.unlisted ? tr('NoviSteps未収録','Not listed in NoviSteps') : tr('未確定グレード','Grade not yet assigned'); face.setAttribute('aria-label', face.title); }
      face.style.backgroundColor = COLORS[grade];
      if (grade === 'PENDING') face.style.fontWeight = '600';
      face.style.color = WHITE.has(grade) ? '#fff' : '#000';
      span.append(face);
      span.title = `NoviSteps: ${gradeLabel(grade)}${provisional ? tr('（投票による暫定値）', ' (provisional vote)') : ''}\n${tr('取得日時', 'Fetched')}: ${new Date(savedAt).toLocaleString(language)}`;
      anchor.append(span);
      wrapper.replaceChildren(...(provisional ? [flask()] : []), anchor);
      const relative = relativeGrade(grade, info.median);
      if (relative && !provisional) {
        const mark = document.createElement('span'); mark.className = `${CLASS}-relative`;
        mark.textContent = relative.label === '--' ? '-\u2009-' : relative.label === '++' ? '+\u2009+' : relative.label;
        mark.dataset.direction = relative.direction;
        const explanation = relative.diff <= -2 ? tr('易しい','Easy') : relative.diff === -1 ? tr('やや易しい','Slightly easy') : relative.diff === 0 ? tr('ふつう','Normal') : relative.diff === 1 ? tr('やや難しい','Slightly hard') : tr('難しい','Hard');
        mark.title = `${tr('ユーザー評価','Community evaluation')}: ${explanation} / ${tr('中央値','Median')}: ${gradeLabel(info.median)}`;
        mark.setAttribute('role','img'); mark.setAttribute('aria-label', mark.title); anchor.append(mark);
      }
    };
    show();
    return wrapper;
  }

  function contestEnd() {
    // Prefer AtCoder's own timestamp when accessible; the DOM is the fallback
    // for userscript managers which isolate page globals.
    try {
      const end = typeof endTime !== 'undefined' ? endTime : window.endTime;
      const value = end?.valueOf();
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
    } catch {}
    const duration = document.querySelector('.contest-duration');
    const times = duration ? [...duration.querySelectorAll('time')] : [];
    // AtCoder also exposes timestamps in links within .contest-duration.
    const candidates = times.length >= 2 ? times : [...(duration?.querySelectorAll('a') ?? [])];
    for (const el of candidates.slice(1).reverse()) {
      const raw = el.getAttribute('datetime') || el.textContent.trim();
      if (!/\d{4}[-/]\d{2}[-/]\d{2}/.test(raw)) continue;
      const timestamp = Date.parse(raw.replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
      if (Number.isFinite(timestamp)) return timestamp;
    }
    return null;
  }
  // Same contest gate as atcoder-difficulty-display (isContestOver.ts).
  const PERMANENT_CONTESTS = new Set(['practice','APG4b','abs','practice2','typical90','math-and-algorithm','tessoku-book']);
  function contestIsOver(id, end, now = Date.now()) {
    return PERMANENT_CONTESTS.has(id) || (end !== null && Number.isFinite(end) && now > end);
  }
  function revealButton(start) {
    const main = document.querySelector('#main-container');
    if (!main || document.getElementById('novisteps-show-grade')) return;
    // Match upstream: prefer the first h2, then the first .h2. Limit the
    // search to page content so other userscripts' menus are not selected.
    const usable = el => !inProblemContent(el) && !el.closest('nav,header,.navbar,.dropdown-menu,#task-statement');
    const heading = [...main.querySelectorAll('h2')].find(usable) ?? [...main.querySelectorAll('.h2')].find(usable);
    const button = document.createElement('input');
    button.type = 'button'; button.id = 'novisteps-show-grade';
    button.className = 'btn btn-info'; button.value = 'Show NoviSteps Grade';
    button.addEventListener('click', () => { button.style.display = 'none'; void start().catch(error => console.warn('[NoviSteps Grade Display]',error)); }, {once:true});
    // Keep a fallback on pages without a heading (e.g. some standings pages).
    if (heading) heading.before(button); else main.prepend(button);
  }
  const contestId = location.pathname.match(/^\/contests\/([^/]+)/)?.[1];
  const route = location.pathname.replace(/\/+$/, '');
  const standingsPage = /^\/contests\/[^/]+\/(?:standings|virtual-standings|virtual_standings)(?:\/|$)/.test(route);
  function classifyPage(path) {
    if (!/^\/contests\/[^/]+(?:\/|$)/.test(path)) return null;
    // Standings are other contest pages: their task dropdown is supported,
    // while the actual rankings and ordinary links remain untouched.
    if (/\/tasks\/[^/]+\/editorial(?:\/[^/]+)?$/.test(path) || /\/editorial(?:\/[^/]+)?$/.test(path)) return 'editorial';
    if (/\/tasks\/[^/]+$/.test(path)) return 'problem';
    if (/\/tasks$/.test(path)) return 'tasks';
    if (/\/submissions(?:\/[^/]+)?$/.test(path)) return 'submissions';
    return 'other';
  }
  const page = classifyPage(route);
  const scorePage = /\/score$/.test(route);
  // Statement markup is authored by the problem setter. Inserting inline
  // badges into its links/cells changes intrinsic table widths and row heights.
  // Do not modify this content, even when it is inserted dynamically.
  const problemContentSelector = '#task-statement,.task-statement,#task-statement-wrapper,table';
  function inProblemContent(el) {
    return page === 'problem' && !!el.closest(problemContentSelector);
  }
  function problemLimits(main) {
    return [...main.querySelectorAll('p')].find(p =>
      !inProblemContent(p) && !p.closest('header,nav,.navbar,.dropdown-menu,.modal') &&
      /メモリ制限|Memory Limit/i.test(p.textContent) && /実行時間制限|Time Limit/i.test(p.textContent));
  }
  // Independently reproduce the placement policy of atcoder-difficulty-display.
  // Preserve existing difficulty colors and navigation layout.
  // Reference: https://github.com/hotarunw/atcoder-difficulty-display/blob/main/src/utils/getElementsColorizable.ts
  function linkTarget(link, data) {
    if (inProblemContent(link)) return null;
    // A bare fragment or query resolves to the current problem URL, but is an
    // action (e.g. ac-revisit), not a link to a problem.
    const href = (link.getAttribute('href') ?? '').trim();
    if (!href || /^[#?]/.test(href) || link.hasAttribute('download')) return null;
    const id = taskId(link.href);
    if (!id || !link.textContent.trim()) return null;
    const menu = link.closest('.dropdown-menu,[role="menu"]');
    const inside = !!menu;
    // Keep ranking cells and sortable headers free of badges, but allow
    // genuine task menus on the same page (including dynamically added ones).
    const cell = link.closest('td,th');
    if (standingsPage && (!inside || cell)) return null;
    if (link.closest('#standings, #standings-table, .standings-table, #virtual-standings') && (!inside || cell)) return null;
    if (new URL(link.href).searchParams.has('lang') && (!inside || !editorialIndex(link.textContent))) return null;
    if ((page === 'tasks' || scorePage) && cell && !cell.previousElementSibling) return null;
    if (page === 'editorial' && link.firstElementChild?.classList.contains('glyphicon-new-window')) return null;
    if (!inside && page === 'problem' && link.closest('h2,.h2')) return null;
    if (link.matches('[data-toggle], [role="tab"], [role="button"], .dropdown-toggle') || link.closest('.btn,button')) return null;
    if (/ac-revisit|フィルター管理|filter management|まとめて開く|open all|新しいタブで開く/i.test(link.textContent.trim())) return null;
    if (/^(?:提出(?:結果)?|問題|解説|質問|順位表|Submit|Submissions|Tasks|Editorial|Clarifications|Standings|日本語|English)$/i.test(link.textContent.trim())) return null;
    if (inside) {
      // Only genuine task choices, not menu commands pointing to a task URL.
      // Accept an indexed problem label or an exact title in the public cache.
      const text = normalizeTitle(link.textContent);
      const indexed = /^(?:[A-Z][A-Z0-9]*|[0-9]+|Ex) - \S/.test(text);
      const contest = new URL(link.href).pathname.split('/')[2];
      const named = (data.contests?.[contest] ?? []).some(row => row.id === id &&
        (normalizeTitle(row.title) === text || (row.index && normalizeTitle(`${row.index} - ${row.title}`) === text)));
      if (!indexed && !named) return null;
      return { id, inside:true, compact:true, dropdown:true };
    }
    if (link.closest('header,.navbar,#navbar,#navbar-collapse,#navbar-fixed-top,#contest-nav-tabs,#contest-nav,.nav-tabs,.nav-pills,.nav,nav')) return null;
    if (!link.closest('#main-container')) return null;
    return { id, inside:false, compact:true };
  }
  function normalizeTitle(text) {
    return text.normalize('NFKC').trim().replace(/\s+/g, ' ').replace(/^([A-Za-z0-9]+)\s*[.\-–:]\s*/, '$1 - ');
  }
  let editorialRows = [];
  const editorialPathId = route.match(/^\/contests\/[^/]+\/tasks\/([\w-]+)\/editorial(?:\/[^/]+)?$/)?.[1] ?? null;
  const editorialList = /^\/contests\/[^/]+\/editorial$/.test(route);
  function editorialIndex(text) {
    return normalizeTitle(text).match(/^([A-Z][A-Z0-9]*|Ex|[0-9]+) - \S/)?.[1] ?? null;
  }
  function editorialTaskId(data, title, contest) {
    const wanted = normalizeTitle(title);
    const rows = data.contests?.[contest] ?? [];
    const matches = rows.filter(row => normalizeTitle(row.title) === wanted || (row.index && normalizeTitle(`${row.index} - ${row.title}`) === wanted));
    if (matches.length === 1) return matches[0].id;
    // The native task list also knows about unlisted and reused (e.g. ADT)
    // tasks. Its contest-local index is authoritative; never synthesize IDs.
    const index = editorialIndex(title);
    const nativeMatches = editorialRows.filter(row => index ? row.index === index : normalizeTitle(row.title) === wanted);
    return nativeMatches.length === 1 ? nativeMatches[0].id : null;
  }
  function editorialHeadings() {
    const headings = [...document.querySelectorAll('#main-container h2,#main-container h3,#main-container h4,#main-container .h2,#main-container .h3,#main-container .h4')]
      .filter(h => !h.closest('nav,header,.navbar,.nav-tabs,.dropdown-menu,.modal,.novisteps-grade-display-popover') && !h.parentElement?.closest('h2,h3,h4,.h2,.h3,.h4'));
    const candidates = headings.map(heading => {
      const link = [...heading.querySelectorAll('a[href]')].find(a => taskId(a.href) && a.textContent.trim());
      const title = heading.textContent.trim();
      return {heading, link, title};
    });
    if (editorialList) return candidates.filter(({link,title}) => link || editorialIndex(title));
    // A single editorial has one problem heading, not a badge on every
    // section or task mentioned in its body. Prefer its primary title link.
    const first = candidates.find(({link,title}) => link || editorialIndex(title));
    return first ? [first] : [];
  }
  function editorialHeadingId(data, entry) {
    return (entry.link && taskId(entry.link.href)) || editorialPathId || editorialTaskId(data,entry.title,contestId);
  }
  async function prepareEditorialTasks(data) {
    if (page !== 'editorial' || !editorialHeadings().some(entry => !editorialHeadingId(data,entry))) return;
    // At most one same-origin read on editorial pages with unresolved titles.
    // Do not make more requests to NoviSteps or assume a missing title's ID.
    try {
      const response = await fetch(`/contests/${encodeURIComponent(contestId)}/tasks`, {credentials:'same-origin',signal:AbortSignal.timeout(5000)});
      if (!response.ok) return;
      const doc = new DOMParser().parseFromString(await response.text(),'text/html');
      editorialRows = [...doc.querySelectorAll('#main-container table tbody tr')].flatMap(row => {
        const cells = row.querySelectorAll(':scope > td');
        if (cells.length < 2) return [];
        const link = [...cells[1].querySelectorAll('a[href]')].find(a => taskId(a.getAttribute('href')));
        const id = link && taskId(link.getAttribute('href'));
        return id ? [{id,index:cells[0].textContent.trim(),title:link.textContent.trim()}] : [];
      });
    } catch (error) { console.warn('[NoviSteps Grade Display] Editorial task list unavailable:',error.message); }
  }
  // Authenticated reads are scoped to the current task or an opened menu. Do not export session cookies or attempt to
  // bypass the service's login, verification or vote-before-results rules.
  function privateVoteRequest(endpoint, id) {
    return new Promise((resolve, reject) => {
      if (Date.now() < Math.max(GM_getValue(PRIVATE_BACKOFF, 0), GM_getValue(SERVER_BACKOFF, 0))) { reject(new Error('Rate limited')); return; }
      GM_xmlhttpRequest({ method:'GET', url:`${BASE}/problems/${endpoint}?taskId=${encodeURIComponent(id)}`,
        anonymous:false, timeout:15000, nocache:true, headers:{Accept:'application/json','Cache-Control':'no-cache'},
        onload(r) {
          if (r.status === 429 || r.status === 503) {
            const retry = r.responseHeaders?.match(/^retry-after:\s*(.+)$/im)?.[1]?.trim();
            const delay = retry && /^\d+$/.test(retry) ? Number(retry)*1000 : Date.parse(retry ?? '')-Date.now();
            const until=Date.now()+Math.max(3600000,Number.isFinite(delay)?delay:0);
            GM_setValue(PRIVATE_BACKOFF,until);GM_setValue(SERVER_BACKOFF,until);
          }
          if (r.status !== 200) { reject(actionError(r.status,`HTTP ${r.status}`,'read')); return; }
          if(/\/login(?:[/?]|$)/.test(r.finalUrl??'')){reject(actionError(401,'Login required','read'));return;}
          try { resolve(JSON.parse(r.responseText)); } catch (e) { reject(e); }
        }, onerror:()=>reject(new Error('Network error')), ontimeout:()=>reject(new Error('Timeout')), onabort:()=>reject(new Error('Aborted')) });
    });
  }
  function actionError(code, reason, stage='write') {
    const error=new Error(reason); error.httpStatus=code; error.stage=stage; return error;
  }
  // Each task/kind shares one promise across the title, limits and dropdown menus.
  // Private read results are kept in memory; temporary command results are cleared after handoff.
  const personal = new Map();
  function personalKey(kind,id) { return `${kind}:${id}`; }
  // The native vote page returns counters only after the signed-in user voted.
  // https://github.com/AtCoder-NoviSteps/AtCoderNoviSteps/blob/main/src/routes/votes/[slug]/+page.server.ts
  function extractVotePage(body,id) {
    const payload=JSON.parse(body.trim().split(/\r?\n/,1)[0]);
    for(const node of payload.nodes ?? []) {
      if(node?.type!=='data'||!Array.isArray(node.data))continue;
      const t=node.data, root=t[0];
      const get=i=>Number.isInteger(i)&&i>=0&&i<t.length?t[i]:undefined;
      const task=get(root?.task);
      if(!task||get(task.task_id)!==id)continue;
      if(get(root.isLoggedIn)!==true)throw actionError(401,'Login required','read');
      const mine=get(root.myVote);
      if(get(mine?.voted)===false)return {grade:null,median:null,counters:null};
      const grade=get(mine?.grade);
      if(get(mine?.voted)!==true||!isRank(grade))throw new Error('Unexpected vote response');
      const stats=get(root.stats), median=get(stats?.grade);
      const rows=get(root.counters), counters={};
      let valid=Array.isArray(rows);
      if(valid)for(const ref of rows){
        const row=get(ref), rank=get(row?.grade), count=get(row?.count);
        if(!isRank(rank)||!Number.isSafeInteger(count)||count<0||get(row?.taskId)!==id||Object.hasOwn(counters,rank)){valid=false;break;}
        counters[rank]=count;
      }
      if(valid&&(!Number.isSafeInteger(Object.values(counters).reduce((a,b)=>a+b,0))||!counters[grade]))valid=false;
      return {grade,median:isRank(median)?median:null,counters:valid?counters:null};
    }
    throw new Error('Unexpected vote page data');
  }
  function votePageRequest(id){
    return new Promise((resolve,reject)=>{
      if(personalBackoff()>Date.now()){reject(new Error('Rate limited'));return;}
      GM_xmlhttpRequest({method:'GET',url:`${BASE}/votes/${encodeURIComponent(id)}/__data.json`,anonymous:false,timeout:15000,nocache:true,headers:{Accept:'application/json','Cache-Control':'no-cache'},
        onload(r){try{
          if(r.status===429||r.status===503){const retry=r.responseHeaders?.match(/^retry-after:\s*(.+)$/im)?.[1]?.trim();const delay=retry&&/^\d+$/.test(retry)?Number(retry)*1000:Date.parse(retry??'')-Date.now();const until=Date.now()+Math.max(3600000,Number.isFinite(delay)?delay:0);GM_setValue(PRIVATE_BACKOFF,until);GM_setValue(SERVER_BACKOFF,until);}
          if(r.status!==200)throw actionError(r.status,`HTTP ${r.status}`,'read');
          if(/\/login(?:[/?]|$)/.test(r.finalUrl??''))throw actionError(401,'Login required','read');
          resolve(extractVotePage(r.responseText,id));
        }catch(e){reject(e);}},onerror:()=>reject(new Error('Network error')),ontimeout:()=>reject(new Error('Timeout')),onabort:()=>reject(new Error('Aborted'))});
    });
  }
  async function fetchPersonal(kind,id) {
    if(kind==='progress') return progressRequest(id);
    return votePageRequest(id);
  }
  const PERSONAL_RETRY_MS = 10000;
  const MANUAL_READ_MS = 5000;
  const VOTE_WRITE_COOLDOWN_MS = 30000;
  const PROGRESS_WRITE_COOLDOWN_MS = 5000;
  function transientPersonalError(error) {
    return /^(?:Network error|Timeout|Aborted|HTTP 50[024])$/.test(error?.message ?? '');
  }
  const lastManualRead = new Map();
  function personalReadDelay(kind,id) {
    return Math.max(0,(lastManualRead.get(personalKey(kind,id))??0)+MANUAL_READ_MS-Date.now());
  }
  function personalBackoff(){return Math.max(GM_getValue(PRIVATE_BACKOFF,0),GM_getValue(SERVER_BACKOFF,0));}
  function personalReadError(error){
    const until=personalBackoff();
    if(until>Date.now()||error?.message==='Rate limited')return tr(`アクセス制限中です。再取得可能日時: ${new Date(until).toLocaleString(language)}`,`Rate limited. Next available: ${new Date(until).toLocaleString(language)}`);
    if(error?.httpStatus===401||error?.httpStatus===403||/Login required|No authenticated task result/.test(error?.message??''))return tr('認証情報を取得できません。NoviStepsのログイン状態を確認してください。','Unable to authenticate. Check your NoviSteps login.');
    return tr(`取得に失敗しました (${error?.httpStatus?'HTTP '+error.httpStatus:error?.message??'Unknown error'})。再取得できます。`,`Read failed (${error?.httpStatus?'HTTP '+error.httpStatus:error?.message??'Unknown error'}). Try again.`);
  }
  function personalEntry(kind,id,operation) {
    const key=personalKey(kind,id);
    const entry={pending:true,failed:false,started:Date.now(),promise:null};
    entry.promise=Promise.resolve().then(operation).then(value=>{entry.pending=false;return value;},error=>{entry.pending=false;entry.failed=true;entry.error=error;throw error;});
    entry.promise.catch(()=>{});
    personal.set(key,entry);
    if(kind==='progress') {
      for(const el of document.querySelectorAll('[data-novisteps-personal-key]')) {
        if(el.dataset.novistepsPersonalKey===key)el.dispatchEvent(new CustomEvent('novisteps-progress-pending'));
      }
    }
    return entry.promise;
  }
  function readPersonal(kind,id,force=false,automatic=false) {
    const key=personalKey(kind,id),entry=personal.get(key);
    if(entry&&(entry.pending||(!force&&!automatic)))return entry.promise;
    if(personalBackoff()>Date.now())return Promise.reject(new Error('Rate limited'));
    const promise=personalEntry(kind,id,async()=>{
      const delay=force?personalReadDelay(kind,id):0;
      if(delay>0)await new Promise(resolve=>setTimeout(resolve,delay));
      if(personalBackoff()>Date.now())throw new Error('Rate limited');
      if(force)lastManualRead.set(key,Date.now());
      return fetchPersonal(kind,id);
    });
    const current=personal.get(key);
    promise.then(value=>notifyPersonal(kind,id,value,null),error=>{
      notifyPersonal(kind,id,null,error);
      // A delayed automatic retry does not keep the UI locked. A manual read or
      // write replaces the entry and cancels this scheduled retry logically.
      if(!force&&!automatic&&transientPersonalError(error))setTimeout(()=>{
        if(personal.get(key)!==current||personalBackoff()>Date.now())return;
        void readPersonal(kind,id,false,true).catch(()=>{});
      },PERSONAL_RETRY_MS);
    });
    return promise;
  }
  function personalLoading(kind,id,force){
    const delay=force?personalReadDelay(kind,id):0;
    return delay>0?tr(`再取得待機中（約${Math.ceil(delay/1000)}秒）…`,`Refresh queued (~${Math.ceil(delay/1000)}s)…`):tr('取得中…','Loading…');
  }
  // Clean up banners and session data left by retired foreground handoffs.
  function clearLegacyHandoff() {
    try { sessionStorage.removeItem('novisteps-grade-handoff-tab-v1'); } catch {}
    if (/^#novisteps-handoff=[a-f0-9-]{36}$/i.test(location.hash)) {
      try { history.replaceState(history.state,'',location.pathname+location.search); } catch {}
    }
    // Remove a leftover banner if the previous script is still present in this document.
    for (const node of document.querySelectorAll('aside[aria-label="AtCoder NoviSteps Grade Display"]')) node.remove();
  }
  function validHandoffResult(kind,value) {
    return kind==='progress'?typeof value==='string'&&Object.hasOwn(PROGRESS,value):
      !!value&&(value.grade===null||isRank(value.grade))&&(value.median===null||isRank(value.median))&&(value.grade!==null||value.median===null)&&(value.counters==null||(isRank(value.grade)&&validCounters(value.counters,value.grade)));
  }
  // One user-confirmed, fixed-purpose command per temporary background tab.
  // No arbitrary URLs, headers, credentials or executable code cross this channel.
  const WORK_PREFIX='novisteps-background-v1:';
  const WORK_TTL=90000;
  const workCooldown=new Map();
  function writeDelay(kind,id){
    const previous=workCooldown.get(personalKey(kind,id));
    return previous===undefined?0:Math.max(0,previous+(kind==='progress'?PROGRESS_WRITE_COOLDOWN_MS:VOTE_WRITE_COOLDOWN_MS)-Date.now());
  }
  const workErrors=new Set(['Login required','Rate limited','Rejected','Verification failed','Mismatch','Unknown result','Tab closed','Timeout','Unavailable']);
  function validWork(req){return !!req&&['progress','vote'].includes(req.kind)&&typeof req.id==='string'&&/^[\w-]+$/.test(req.id)
    && Number.isFinite(req.expires)&&req.expires>Date.now()&&req.expires<=Date.now()+WORK_TTL
    && (req.kind==='progress'?Object.hasOwn(PROGRESS,req.expected):isRank(req.expected));}
  function workMessage(error){
    const code=Number.isInteger(error?.httpStatus)&&error.httpStatus>0?` (HTTP ${error.httpStatus})`:'';
    const messages={
      'Login required':tr('NoviStepsにログインしてください。','Sign in to NoviSteps.'),
      'Rate limited':tr('アクセス制限中です。時間をおいて確認してください。','Rate limited. Try later.'),
      'Rejected':tr('本家が更新を拒否しました。ログイン・認証状態を確認してください。','NoviSteps rejected the update. Check login and verification.'),
      'Verification failed':tr('更新後の確認に失敗しました。再取得で確認してください。','Verification failed. Read again to check the result.'),
      'Mismatch':tr('指定した状態を確認できませんでした。再取得で確認してください。','Requested state not confirmed. Read again to check.'),
      'Unknown result':tr('更新結果が不明です。再取得で確認してください。','Update result unknown. Read again to check.'),
      'Tab closed':tr('操作タブが閉じられました。再取得で確認してください。','Action tab closed. Read again to check.'),
      'Timeout':tr('操作がタイムアウトしました。再取得で確認してください。','Action timed out. Read again to check.'),
      'Unavailable':tr('バックグラウンド更新を利用できません。Userscriptの権限を確認してください。','Background updates unavailable. Check userscript permissions.'),
      'Cooldown':tr('連続更新の間隔制限中です。少し待ってから更新してください。','Wait briefly before updating again.'),
      'Busy':tr('別の更新処理が実行中です。','Another update is in progress.')
    };
    return (messages[error?.message]??messages['Unknown result'])+code;
  }
  let workBusy=false;
  function writeInBackground(kind,id,expected){
    const pk=personalKey(kind,id);
    if(workBusy||personal.get(pk)?.pending)return Promise.reject(new Error('Busy'));
    if(Date.now()<Math.max(GM_getValue(PRIVATE_BACKOFF,0),GM_getValue(SERVER_BACKOFF,0)))return Promise.reject(new Error('Rate limited'));
    if(writeDelay(kind,id)>0)return Promise.reject(new Error('Cooldown'));
    if(typeof GM_openInTab!=='function'||typeof GM_addValueChangeListener!=='function'||typeof GM_removeValueChangeListener!=='function'||typeof GM_deleteValue!=='function')return Promise.reject(new Error('Unavailable'));
    const req={kind,id,expected,expires:Date.now()+WORK_TTL};
    if(!validWork(req))return Promise.reject(new Error('Unavailable'));
    workBusy=true;workCooldown.set(pk,Date.now());
    const result=personalEntry(kind,id,()=>new Promise((resolve,reject)=>{
      const nonce=crypto.randomUUID(),key=WORK_PREFIX+nonce,resultKey=key+':result';
      let tab,listener,timer,done=false;
      function finish(value,error,close=true){
        if(done)return;done=true;clearTimeout(timer);window.removeEventListener('pagehide',leave);
        if(listener!==undefined)GM_removeValueChangeListener(listener);
        GM_deleteValue(key);GM_deleteValue(key+':started');GM_deleteValue(resultKey);
        if(close)try{tab?.close();}catch{}
        if(error)reject(error);else resolve(value);
      }
      const leave=()=>finish(null,new Error('Tab closed'));
      try{
        GM_setValue(key,req);
        listener=GM_addValueChangeListener(resultKey,(_k,_old,r,remote)=>{
          if(!remote||done||Date.now()>req.expires||r?.kind!==kind||r.id!==id)return;
          if(workErrors.has(r.error)){finish(null,actionError(Number.isInteger(r.status)?r.status:0,r.error));return;}
          if(!validHandoffResult(kind,r.value))return;
          if((kind==='vote'?r.value.grade:r.value)!==expected){finish(null,new Error('Mismatch'));return;}
          finish(r.value,null);
        });
        timer=setTimeout(()=>finish(null,new Error('Timeout')),Math.max(0,req.expires-Date.now()));
        window.addEventListener('pagehide',leave,{once:true});
        // Top-level navigation uses the site's own existing login session.
        tab=GM_openInTab(`${BASE}/problems/${encodeURIComponent(id)}#novisteps-worker=${nonce}`,{active:false,insert:true,setParent:true});
        if(!tab)throw new Error('Unavailable');
        tab.onclose=()=>finish(null,new Error('Tab closed'),false);
      }catch{finish(null,new Error('Unavailable'));}
    }));
    return result.then(value=>{workBusy=false;notifyPersonal(kind,id,value,null);return value;},error=>{workBusy=false;notifyPersonal(kind,id,null,error);throw error;});
  }
  async function runBackgroundWorker(){
    if(window.top!==window.self)return;
    const hash=location.hash.match(/^#novisteps-worker=([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i);
    if(!hash)return;
    const key=WORK_PREFIX+hash[1],req=GM_getValue(key,null);
    if(!validWork(req))return;
    const publish=(value,error,status)=>{if(validWork(GM_getValue(key,null)))GM_setValue(key+':result',{kind:req.kind,id:req.id,...(error?{error,status:status||0}:{value})});};
    const expectedPath=`/problems/${encodeURIComponent(req.id)}`;
    if(location.pathname.replace(/\/$/,'')!==expectedPath){publish(null,'Login required');return;}
    // A reload must never repeat a write, even if its first response was lost.
    if(GM_getValue(key+':started',false))return;
    GM_setValue(key+':started',true);
    const request=async(path,options={})=>{
      if(!validWork(GM_getValue(key,null)))throw new Error('Timeout');
      if(Date.now()<Math.max(GM_getValue(PRIVATE_BACKOFF,0),GM_getValue(SERVER_BACKOFF,0)))throw new Error('Rate limited');
      const res=await fetch(path,{credentials:'same-origin',mode:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000),...options});
      if(res.status===429||res.status===503){const retry=res.headers.get('Retry-After');const delay=retry&&/^\d+$/.test(retry)?Number(retry)*1000:Date.parse(retry??'')-Date.now();const until=Date.now()+Math.max(3600000,Number.isFinite(delay)?delay:0);GM_setValue(PRIVATE_BACKOFF,until);GM_setValue(SERVER_BACKOFF,until);throw actionError(res.status,'Rate limited');}
      if(!res.ok)throw actionError(res.status,res.status===401?'Login required':res.status>=500?'Network error':'Rejected');
      return res;
    };
    const read=async()=>{
      const opts={headers:{Accept:'application/json'}};
      if(req.kind==='progress')return extractProgress(await (await request(`${expectedPath}/__data.json`,opts)).text(),req.id);
      return extractVotePage(await (await request(`/votes/${encodeURIComponent(req.id)}/__data.json`,opts)).text(),req.id);
    };
    let ambiguous=false;
    try{
      const path=req.kind==='progress'?'/problems?/update':'/problems?/voteAbsoluteGrade';
      const body=new URLSearchParams(req.kind==='progress'?{taskId:req.id,submissionStatus:req.expected}:{taskId:req.id,grade:req.expected});
      const res=await request(path,{method:'POST',headers:{Accept:'application/json','x-sveltekit-action':'true'},body});
      if(res.status!==204){
        let action;try{action=await res.json();}catch{ambiguous=true;}
        if(action?.type==='failure'||action?.type==='error'){const code=Number.isInteger(action.status)?action.status:400;if(code===429||code===503){const until=Date.now()+3600000;GM_setValue(PRIVATE_BACKOFF,until);GM_setValue(SERVER_BACKOFF,until);throw actionError(code,'Rate limited');}throw actionError(code,code===401?'Login required':code>=500?'Network error':'Rejected');}
        if(action?.type!=='success')ambiguous=true;
      }
    }catch(error){
      if(workErrors.has(error.message)){publish(null,error.message,error.httpStatus);return;}
      // Lost response: verify once, never send the POST again.
      ambiguous=true;
    }
    try{
      const value=await read();
      if(!validHandoffResult(req.kind,value))throw new Error('Verification failed');
      if((req.kind==='vote'?value.grade:value)!==req.expected){publish(null,ambiguous?'Unknown result':'Mismatch');return;}
      publish(value);
    }catch(error){publish(null,workErrors.has(error.message)?error.message:'Verification failed',error.httpStatus);}
  }
  function notifyPersonal(kind,id,value,error) {
    const key=personalKey(kind,id);
    for(const el of document.querySelectorAll('[data-novisteps-personal-key]')) {
      if(el.dataset.novistepsPersonalKey===key) el.dispatchEvent(new CustomEvent('novisteps-personal-result',{detail:{value,error}}));
    }
  }
  function validCounters(counters,mine){
    return !!counters&&typeof counters==='object'&&!Array.isArray(counters)&&Object.keys(counters).every(g=>isRank(g)&&Number.isSafeInteger(counters[g])&&counters[g]>=0)&&counters[mine]>0&&Number.isSafeInteger(Object.values(counters).reduce((a,b)=>a+b,0));
  }
  // SVG ring plus a readable legend: no external chart dependency.
  function voteDistribution(result){
    const section=document.createElement('section');section.className=`${CLASS}-distribution`;
    const head=document.createElement('h4');head.textContent=tr('投票分布','Vote distribution');section.append(head);
    if(!validCounters(result.counters,result.grade)){const note=document.createElement('div');note.textContent=tr('分布を取得できませんでした。再取得してください。','Distribution unavailable. Refresh to retry.');section.append(note);return section;}
    const total=Object.values(result.counters).reduce((a,b)=>a+b,0);
    const svg=(name,attrs={},content)=>{const el=document.createElementNS('http://www.w3.org/2000/svg',name);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v));if(content!==undefined)el.textContent=content;return el;};
    const chart=svg('svg',{viewBox:result.median?'0 0 240 256':'0 0 240 240',role:'img','aria-label':tr(`投票分布、合計${total}票`,`Vote distribution, ${total} votes`)});
    let offset=0;const circumference=2*Math.PI*86;
    const legend=document.createElement('div');legend.className=`${CLASS}-distribution-legend`;
    for(const grade of ORDER){const count=result.counters[grade]??0;if(!count)continue;
      const length=count/total*circumference;
      const arc=svg('circle',{cx:120,cy:120,r:86,fill:'none',stroke:COLORS[grade],'stroke-width':56,'stroke-dasharray':`${length} ${Math.max(0,circumference-length)}`,'stroke-dashoffset':-offset,transform:'rotate(-90 120 120)'});
      const pct=(100*count/total).toLocaleString(language,{maximumFractionDigits:1});
      const description=`${gradeLabel(grade)}: ${count}${tr('票',' votes')} (${pct}%)`;
      arc.append(svg('title',{},description));chart.append(arc);offset+=length;
      const item=document.createElement('div');item.className=`${CLASS}-distribution-item`;
      const swatch=document.createElement('span');swatch.className=`${CLASS}-distribution-swatch`;swatch.style.backgroundColor=COLORS[grade];
      item.append(swatch,document.createTextNode(`${grade===result.grade?'✓ ':''}${description}`));legend.append(item);
    }
    if(isRank(result.median)){chart.append(svg('line',{x1:120,y1:178,x2:120,y2:234,stroke:'currentColor','stroke-width':2}),svg('text',{x:120,y:249,'text-anchor':'middle',fill:'currentColor','font-size':11},`${tr('中央値','Median')}: ${gradeLabel(result.median)}`));}
    chart.append(svg('text',{x:120,y:118,'text-anchor':'middle',fill:'currentColor','font-size':25,'font-weight':600},total),svg('text',{x:120,y:137,'text-anchor':'middle',fill:'currentColor','font-size':12},tr('票','votes')));
    section.append(chart,legend);return section;
  }
  function voteControls(id) {
    const panel=document.createElement('div');panel.dataset.novistepsPersonalKey=personalKey('vote',id);
    const heading=document.createElement('h4');heading.textContent=tr('難易度投票','Difficulty vote');
    const check=document.createElement('button');check.type='button';check.className='btn btn-default btn-xs';check.textContent=tr('再取得','Refresh');check.hidden=false;
    const status=document.createElement('div');status.setAttribute('role','status');
    const grid=document.createElement('div');grid.className=`${CLASS}-vote-grid`;
    // Same Q/D grouping as the upstream voteForm on /votes/[slug].
    const qRow=document.createElement('div');qRow.className=`${CLASS}-vote-row`;
    const dRow=document.createElement('div');dRow.className=`${CLASS}-vote-row`;
    grid.append(qRow,dRow);
    const distribution=document.createElement('div');
    let mine=null,busy=false,loaded=false;
    const buttons=[];
    const lock=flag=>{busy=flag;check.disabled=flag;for(const btn of buttons)btn.disabled=flag||!loaded;};
    const update=result=>{loaded=true;mine=result.grade;distribution.replaceChildren(...(isRank(mine)?[voteDistribution(result)]:[]));for(const btn of buttons){btn.setAttribute('aria-pressed',String(btn.dataset.grade===mine));}status.textContent=isRank(mine)?'':tr('未投票','Not voted');check.hidden=false;};
    async function read(retry=false){if(busy)return;lock(true);status.textContent=personalLoading('vote',id,retry);try{update(await readPersonal('vote',id,retry));}catch(e){loaded=false;distribution.replaceChildren();check.hidden=false;status.textContent=personalReadError(e);}finally{lock(false);}}
    panel.addEventListener('novisteps-personal-result',event=>{if(busy)return;if(event.detail.error){loaded=false;distribution.replaceChildren();check.hidden=false;status.textContent=personalReadError(event.detail.error);}else update(event.detail.value);lock(false);});
    check.addEventListener('click',()=>void read(true));
    for(const grade of ORDER){const btn=document.createElement('button');btn.type='button';btn.dataset.grade=grade;btn.textContent=gradeLabel(grade);btn.style.backgroundColor=COLORS[grade];btn.style.borderColor=COLORS[grade];btn.style.color=WHITE.has(grade)?'#fff':'#000';btn.setAttribute('aria-pressed','false');btn.title=tr(`${gradeLabel(grade)} に投票`,`Vote ${gradeLabel(grade)}`);buttons.push(btn);(grade.startsWith('Q')?qRow:dRow).append(btn);
      btn.addEventListener('click',async()=>{if(busy||!loaded||mine===grade)return;if(!window.confirm(tr(`NoviStepsで ${id} に ${gradeLabel(grade)} と投票しますか？`,`Vote ${gradeLabel(grade)} for ${id} on NoviSteps?`)))return;lock(true);check.hidden=true;status.textContent=tr('投票中…','Voting…');try{update(await writeInBackground('vote',id,grade));}catch(e){if(!['Busy','Cooldown','Unavailable','Rate limited'].includes(e.message)){loaded=false;distribution.replaceChildren();}check.hidden=false;status.textContent=workMessage(e);}finally{lock(false);}});
    }
    panel.append(heading,status,check,grid,distribution);void read();return panel;
  }
  let activeMenu=null;
  function closeGradeMenu(restore=false){if(!activeMenu)return;const {button,panel}=activeMenu;activeMenu=null;button.setAttribute('aria-expanded','false');panel.remove();if(restore&&button.isConnected)button.focus();}
  function openGradeMenu(button,id){if(activeMenu?.button===button){closeGradeMenu(true);return;}closeGradeMenu();
    const panel=document.createElement('div');panel.className=`${CLASS}-popover`;panel.setAttribute('role','dialog');panel.setAttribute('aria-label',`NoviSteps: ${id}`);
    const head=document.createElement('div');head.style.cssText='display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px';const title=document.createElement('strong');title.textContent=`NoviSteps · ${id}`;const close=document.createElement('button');close.type='button';close.className=`${CLASS}-close`;close.innerHTML='&times;';close.title=tr('閉じる','Close');close.setAttribute('aria-label',tr('閉じる','Close'));close.addEventListener('click',()=>closeGradeMenu(true));head.append(title,close);panel.append(head);
    const showProgress=settings.progress;
    if(showProgress)panel.append(progressControls(id));if(showProgress&&settings.vote)panel.append(document.createElement('hr'));if(settings.vote)panel.append(voteControls(id));
    const rect=button.getBoundingClientRect();panel.style.visibility='hidden';document.body.append(panel);const width=panel.offsetWidth,height=panel.offsetHeight;panel.style.left=`${Math.max(8,Math.min(rect.left,innerWidth-width-8))}px`;panel.style.top=`${Math.max(8,Math.min(rect.bottom+6,innerHeight-height-8))}px`;panel.style.visibility='visible';button.setAttribute('aria-expanded','true');activeMenu={button,panel};close.focus({preventScroll:true});
  }
  document.addEventListener('click',event=>{if(activeMenu&&!activeMenu.panel.contains(event.target)&&!activeMenu.button.contains(event.target))closeGradeMenu();},true);
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&activeMenu){event.preventDefault();closeGradeMenu(true);}});
  window.addEventListener('resize',()=>closeGradeMenu());
  // Current user's NoviSteps status. Never infer a personal status from the
  // anonymous public grade cache. Private state is kept only in page memory.
  const PROGRESS = Object.freeze({
    ns: ['未挑戦','Not attempted','#ffffff','#333333'],
    wa: ['挑戦中','In progress','#f0ad4e','#ffffff'],
    ac_with_editorial: ['解説AC','AC with editorial','#00aeef','#ffffff'],
    ac: ['AC','AC','#5cb85c','#ffffff'],
  });
  function progressLabel(value) { return Object.hasOwn(PROGRESS,value) ? tr(...PROGRESS[value].slice(0,2)) : tr('未取得','Not checked'); }
  function extractProgress(body,id) {
    const payload=JSON.parse(body.trim().split(/\r?\n/,1)[0]);
    for(const node of payload.nodes ?? []) {
      if(node?.type!=='data'||!Array.isArray(node.data)) continue;
      const t=node.data;
      const deref=i=>Number.isInteger(i)&&i>=0&&i<t.length?t[i]:undefined;
      const row=deref(t[0]?.taskResult);
      if(!row||deref(row.task_id)!==id) continue;
      const state=deref(row.status_name);
      // A signed-in user is required for this route; do not accept a public row.
      if(typeof deref(row.user_id)!=='string'||!deref(row.user_id)) continue;
      if(Object.hasOwn(PROGRESS,state)) return state;
    }
    throw new Error('No authenticated task result');
  }
  function progressRequest(id) {
    return new Promise((resolve,reject)=>{
      if(Date.now()<Math.max(GM_getValue(PRIVATE_BACKOFF,0),GM_getValue(SERVER_BACKOFF,0))) {reject(new Error('Rate limited'));return;}
      const url=`${BASE}/problems/${encodeURIComponent(id)}/__data.json`;
      const options={method:'GET',url,anonymous:false,timeout:15000,nocache:true,
        headers:{Accept:'application/json','Cache-Control':'no-cache'},
        onload(r){
          if(r.status===429||r.status===503){
            const retry=r.responseHeaders?.match(/^retry-after:\s*(.+)$/im)?.[1]?.trim();
            const delay=retry&&/^\d+$/.test(retry)?Number(retry)*1000:Date.parse(retry??'')-Date.now();
            const until=Date.now()+Math.max(3600000,Number.isFinite(delay)?delay:0);
            GM_setValue(PRIVATE_BACKOFF,until);GM_setValue(SERVER_BACKOFF,until);
          }
          try{
            if(r.status!==200) throw actionError(r.status,`HTTP ${r.status}`,'read');
            if(/\/login(?:[/?]|$)/.test(r.finalUrl??'')) throw actionError(401,'Login required','read');
            resolve(extractProgress(r.responseText,id));
          }catch(e){reject(e);}
        },onerror:()=>reject(new Error('Network error')),ontimeout:()=>reject(new Error('Timeout')),onabort:()=>reject(new Error('Aborted'))};
      GM_xmlhttpRequest(options);
    });
  }
  function progressControls(id) {
    const wrap=document.createElement('div');wrap.className=`${CLASS}-progress`;wrap.dataset.novistepsPersonalKey=personalKey('progress',id);
    const caption=document.createElement('span');caption.className=`${CLASS}-progress-caption`;caption.textContent=`${tr('NoviSteps 挑戦状況','NoviSteps progress')}:`;
    const picker=document.createElement('span');picker.className=`${CLASS}-progress-picker`;
    const trigger=document.createElement('button');trigger.type='button';trigger.className=`${CLASS}-progress-trigger`;trigger.disabled=true;trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');
    const choices=document.createElement('div');choices.className=`${CLASS}-progress-options`;choices.hidden=true;choices.setAttribute('role','menu');choices.setAttribute('aria-label',tr('挑戦状況の選択','Choose progress'));
    const apply=document.createElement('button');apply.type='button';apply.className=`${CLASS}-progress-apply`;apply.textContent=tr('更新','Update');apply.disabled=true;
    const revert=document.createElement('button');revert.type='button';revert.className=`${CLASS}-progress-revert`;revert.textContent=tr('元に戻す','Revert');revert.title=tr('未確定の変更を取り消す','Discard unsaved changes');revert.disabled=true;
    const actions=document.createElement('span');actions.className=`${CLASS}-progress-actions`;picker.append(trigger,choices);actions.append(picker,apply,revert);
    const retry=document.createElement('button');retry.type='button';retry.className=`${CLASS}-progress-retry`;retry.textContent=tr('再取得','Refresh');retry.hidden=false;actions.append(retry);
    const message=document.createElement('span');message.setAttribute('role','status');
    let busy=false,known=null,draft=null,placeholder=tr('取得中…','Loading…'),timer;
    const pending=()=>personal.get(personalKey('progress',id))?.pending===true;
    const dirty=()=>!!known&&!!draft&&draft!==known;
    const palette=(el,state)=>{
      el.style.setProperty('background-color',state?PROGRESS[state][2]:'#fff','important');
      el.style.setProperty('color',state?PROGRESS[state][3]:'#333','important');
      el.style.setProperty('border-color',state&&state!=='ns'?PROGRESS[state][2]:'#aaa','important');
    };
    function closeChoices(focus=false){choices.hidden=true;trigger.setAttribute('aria-expanded','false');if(focus&&!trigger.disabled)trigger.focus({preventScroll:true});}
    const options=Object.keys(PROGRESS).map(state=>{
      const el=document.createElement('button');el.type='button';el.className=`${CLASS}-progress-option`;el.dataset.status=state;el.textContent=progressLabel(state);el.setAttribute('role','menuitemradio');el.setAttribute('aria-checked','false');palette(el,state);
      el.addEventListener('click',event=>{event.stopPropagation();if(busy||pending()||!known)return;draft=state;paint();showDraft();closeChoices(true);});return el;
    });
    choices.append(...options);
    function openChoices(){if(trigger.disabled)return;choices.hidden=false;trigger.setAttribute('aria-expanded','true');(options.find(el=>el.dataset.status===draft)??options[0]).focus({preventScroll:true});}
    trigger.addEventListener('click',event=>{event.stopPropagation();if(choices.hidden)openChoices();else closeChoices();});
    picker.addEventListener('focusout',event=>{if(!picker.contains(event.relatedTarget))closeChoices();});
    picker.addEventListener('keydown',event=>{
      if(event.key==='Escape'&&!choices.hidden){event.preventDefault();event.stopPropagation();closeChoices(true);return;}
      if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
      if(trigger.disabled)return;event.preventDefault();event.stopPropagation();
      if(choices.hidden){openChoices();return;}
      const i=options.indexOf(document.activeElement);const next=event.key==='Home'?0:event.key==='End'?options.length-1:(i+(event.key==='ArrowUp'?-1:1)+options.length)%options.length;options[next].focus({preventScroll:true});
    });
    function showDraft(){
      if(!dirty()){message.textContent='';return;}
      const delay=writeDelay('progress',id);
      message.textContent=delay>0?tr(`あと${Math.ceil(delay/1000)}秒で更新可能`,`Update available in ${Math.ceil(delay/1000)}s`):'';
    }
    function paint(){
      const shown=known?draft??known:null;
      trigger.textContent=shown?progressLabel(shown):placeholder;
      trigger.dataset.status=shown??'';
      trigger.setAttribute('aria-label',`${tr('NoviSteps 挑戦状況の表示・変更','View or change NoviSteps progress')}: ${trigger.textContent}`);
      palette(trigger,shown);
      for(const option of options)option.setAttribute('aria-checked',String(option.dataset.status===shown));
      const blocked=busy||pending();const delay=writeDelay('progress',id);
      trigger.disabled=blocked||!known;retry.disabled=blocked;apply.disabled=blocked||!dirty()||delay>0;revert.disabled=blocked||!dirty();
      if(trigger.disabled)closeChoices();
      clearTimeout(timer);
      if(dirty()&&!blocked&&delay>0)timer=setTimeout(()=>{if(!wrap.isConnected)return;paint();showDraft();},Math.min(1000,delay)+5);
    }
    function lock(flag){busy=flag;paint();}
    function setState(state,preserveDraft=false){
      // Reopening the other view or a duplicate read of the same state must not
      // silently discard a selection the user has not confirmed yet.
      if(!preserveDraft||known!==state||!draft)draft=state;
      known=state;paint();retry.hidden=false;
    }
    function fail(text){known=null;draft=null;placeholder=tr('未取得','Unavailable');paint();retry.hidden=false;message.textContent=text;}
    async function read(force=false){if(busy)return;lock(true);placeholder=tr('取得中…','Loading…');paint();message.textContent=force?personalLoading('progress',id,true):'';try{setState(await readPersonal('progress',id,force));showDraft();}catch(e){fail(personalReadError(e));}finally{lock(false);}}
    wrap.addEventListener('novisteps-progress-pending',()=>{if(!busy)message.textContent=tr('処理中…','Working…');paint();});
    wrap.addEventListener('novisteps-personal-result',event=>{if(busy)return;if(event.detail.error){fail(personalReadError(event.detail.error));}else{setState(event.detail.value,true);showDraft();}lock(false);});
    retry.addEventListener('click',()=>void read(true));
    revert.addEventListener('click',()=>{if(busy||pending()||!dirty())return;draft=known;closeChoices();paint();showDraft();});
    // The explicit Update button is the only confirmation; never send a delayed
    // or duplicate POST automatically, even during the local cooldown.
    apply.addEventListener('click',async()=>{
      const next=draft;
      if(busy||pending()||!known||!Object.hasOwn(PROGRESS,next)||next===known)return;
      if(writeDelay('progress',id)>0){paint();showDraft();return;}
      lock(true);retry.hidden=true;message.textContent=tr('更新中…','Updating…');
      try{setState(await writeInBackground('progress',id,next));showDraft();}
      catch(e){
        if(!['Busy','Cooldown','Unavailable','Rate limited'].includes(e.message)){known=null;draft=null;}
        placeholder=tr('未取得','Unavailable');paint();retry.hidden=false;
        if(e.message==='Cooldown')showDraft();else message.textContent=workMessage(e);
      }finally{lock(false);}
    });
    wrap.append(caption,actions,message);paint();lock(false);void read();return wrap;
  }
  function hasInlineProgress(id) {
    const inline=document.getElementById('novisteps-problem-progress');
    return !!inline && inline.dataset.novistepsPersonalKey===personalKey('progress',id);
  }
  // Mount one independent progress row before rendering grade buttons.
  function mountProblemProgress(data) {
    if(page!=='problem'||!settings.progress)return;
    const id=taskId(location.href),main=document.querySelector('#main-container');
    if(!id||!main||hasInlineProgress(id))return;
    if(data&&!Object.hasOwn(data.grades,id))return;
    const limits=problemLimits(main);
    const heading=[...main.querySelectorAll('.h2,h2')].find(el=>!inProblemContent(el)&&!el.closest('header,nav,.navbar,#contest-nav-tabs,.nav-tabs,.nav,.dropdown-menu,#task-statement')&&el.textContent.trim());
    const row=progressControls(id);row.id='novisteps-problem-progress';row.classList.add(`${CLASS}-progress-inline`);
    if(limits)limits.after(row);
    else if(heading) {
      const anchor=heading.closest('p,h2,div')??heading;
      if(anchor===main)main.prepend(row);else anchor.after(row);
    } else main.prepend(row);
  }
  // Place immediately after the actual title, not after other userscripts' controls.
  function appendHeadingBadge(heading, element) {
    const isControl = node => node.nodeType === 1 && (node.matches('button,input,select,.btn,.btn-group,.dropdown,.dropdown-menu,[role="button"],a[data-toggle],a:has(.glyphicon-new-window)') || node.querySelector('button,input,select,.btn,.btn-group,[role="button"]'));
    const nodes = [...heading.childNodes];
    const firstControl = nodes.find(isControl);
    if (firstControl) {
      // Insert before the first control, leaving any other existing title markup intact.
      heading.insertBefore(element, firstControl);
    } else heading.append(element);
  }
  // A zero-width inline box can wrap onto the next line independently of
  // its link. Never move a badge vertically back onto text in that case.
  // Reserve real space in normal flow whenever the overlay is unsafe.
  let taskLayoutFrame = 0;
  let taskTableObserver = null;
  const observedTaskTables = new WeakSet();
  const tableBadgeTargets = new WeakMap();
  const tableBadgeSlots = new WeakMap();
  const SLOT = `${CLASS}-task-slot`;
  const PAIR = `${CLASS}-task-pair`;
  function setTaskLayout(slot, mode) {
    const target = tableBadgeTargets.get(slot);
    let pair = slot.parentElement?.classList.contains(PAIR) ? slot.parentElement : null;
    if (mode === 'flow' && !pair && target?.parentNode === slot.parentNode) {
      pair = document.createElement('span');
      pair.className = PAIR;
      target.before(pair);
      pair.append(target, slot);
    }
    if (pair) pair.dataset.layout = mode;
    slot.dataset.layout = mode;
  }
  function lastTaskTextRect(target) {
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    let last = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width > 0 && rect.height > 0) last = rect;
      }
    }
    return last;
  }
  function overlayPosition(slot) {
    const target = tableBadgeTargets.get(slot);
    const cell = slot.closest('td,th');
    const badge = slot.firstElementChild;
    if (!target || !cell || !badge || !slot.getClientRects().length) return null;
    const text = lastTaskTextRect(target);
    const point = slot.getBoundingClientRect();
    if (!text || getComputedStyle(target).display !== 'inline' ||
        point.top < text.top - 1 || point.top > text.bottom + 1 ||
        point.left < text.right - .5) return null;
    const cellRect = cell.getBoundingClientRect();
    const style = getComputedStyle(cell);
    const width = badge.getBoundingClientRect().width;
    const height = badge.getBoundingClientRect().height;
    const right = point.left + 4 + width + (badge.querySelector(`.${CLASS}-relative`) ? 5 : 0);
    const center = text.top + text.height / 2;
    if (!width || right > cellRect.right - parseFloat(style.paddingRight || 0) - parseFloat(style.borderRightWidth || 0) + .5 ||
        center - height / 2 < cellRect.top || center + height / 2 > cellRect.bottom) return null;
    // Another extension may place text, icons or controls after the link.
    // Do not overlay any of that content, even if the cell itself is wide.
    const range = document.createRange();
    range.setStartAfter(slot);
    range.setEnd(cell, cell.childNodes.length);
    for (const r of range.getClientRects()) {
      if (r.width > 0 && r.height > 0 && r.left < right && r.right > point.left + 3 &&
          r.top < center + height / 2 && r.bottom > center - height / 2) return null;
    }
    return center - point.top;
  }
  function layoutTaskBadges() {
    taskLayoutFrame = 0;
    const slots = [...document.querySelectorAll(`.${SLOT}`)].filter(slot => {
      const target = tableBadgeTargets.get(slot);
      if (!target?.isConnected || target.parentNode !== slot.parentNode) {
        slot.remove(); return false;
      }
      if (target.nextSibling !== slot) target.after(slot);
      return true;
    });
    // Measure with no badge width first, then move unsafe slots into flow.
    // Flow fallbacks can reflow other cells, so verify the remaining overlays.
    for (const slot of slots) setTaskLayout(slot, 'probe');
    let remaining = slots;
    for (let pass = 0; pass < 4 && remaining.length; pass++) {
      const positions = remaining.map(slot => ({slot, center:overlayPosition(slot)}));
      const unsafe = positions.filter(p => p.center === null);
      for (const p of unsafe) setTaskLayout(p.slot, 'flow');
      remaining = positions.filter(p => p.center !== null).map(p => p.slot);
      if (!unsafe.length) {
        for (const p of positions) {
          p.slot.style.setProperty('--novisteps-text-center', `${p.center}px`);
          setTaskLayout(p.slot, 'overlay');
        }
        return;
      }
    }
    // Keep the problem title and grade together even when the cell is narrow.
    for (const slot of remaining) setTaskLayout(slot, 'flow');
  }
  function scheduleTaskLayout() {
    if (!taskLayoutFrame) taskLayoutFrame = requestAnimationFrame(layoutTaskBadges);
  }
  const tableContentObserver = new MutationObserver(records => {
    if (records.some(r => {
      const el = r.target.nodeType === 1 ? r.target : r.target.parentElement;
      if (!el || el.closest(`.${SLOT},.${WRAP}`)) return false;
      if (r.type !== 'childList') return true;
      return [...r.addedNodes,...r.removedNodes].some(n => n.nodeType !== 1 ||
        !n.matches(`.${SLOT},.${WRAP}`));
    })) scheduleTaskLayout();
  });
  function mountTaskBadge(target, element) {
    const slot = document.createElement('span');
    slot.className = SLOT;
    slot.dataset.layout = 'flow';
    tableBadgeTargets.set(slot,target);
    tableBadgeSlots.set(target,slot);
    slot.append(element); target.after(slot);
    const table = target.closest('table');
    if (table && !observedTaskTables.has(table)) {
      observedTaskTables.add(table);
      tableContentObserver.observe(table,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','style','hidden']});
      if (typeof ResizeObserver !== 'undefined') {
        taskTableObserver ??= new ResizeObserver(scheduleTaskLayout);
        taskTableObserver.observe(table);
        if(table.parentElement) taskTableObserver.observe(table.parentElement);
      }
    }
    scheduleTaskLayout();
  }
  if (page && page !== 'problem') {
    window.addEventListener('resize', scheduleTaskLayout);
    document.fonts?.ready.then(scheduleTaskLayout);
    document.fonts?.addEventListener('loadingdone', scheduleTaskLayout);
  }

  function render(data) {
    if (!data) return;
    mountProblemProgress(data);
    function insert(target, id, { inside = false, compact = true, headingLink = null, unresolved = false } = {}) {
      if (!target) return;
      if (target.dataset.novistepsGradeAttached === 'true') {
        const tableLink = !inside && !headingLink && !target.matches('h2,h3,h4,.h2,.h3,.h4') && page !== 'problem' && target.closest('td,th') && target.closest('table');
        if (!tableLink) return;
        const slot = tableBadgeSlots.get(target);
        if (slot?.isConnected && slot.parentNode === target.parentNode) { scheduleTaskLayout(); return; }
        slot?.remove();
        // A dynamically replaced link may have copied our old dataset flag.
        delete target.dataset.novistepsGradeAttached;
      }
      const info = unresolved ? {grade:'PENDING',provisional:false,unlisted:true,unresolved:true} : gradeFor(data, id);
      if (!info) return;
      const element = badge(info, data.savedAt, compact, id, target.matches('h2,h3,h4,.h2,.h3,.h4'));
      element.classList.add(`${WRAP}-after`);
      if (target.matches('h2,h3,h4,.h2,.h3,.h4')) element.classList.add(`${CLASS}-heading`);
      if (inside && target.matches('a')) element.classList.add(`${CLASS}-dropdown`);
      if (headingLink) headingLink.after(element);
      else if (target.matches('h2,h3,h4,.h2,.h3,.h4')) appendHeadingBadge(target, element);
      else if (inside) {
        // Never nest a grade button in a navigational anchor. Preserve the li > a structure.
        const parent=target.parentElement;
        if(parent && parent.matches('li,div') && parent.querySelectorAll(':scope > a').length===1 && !parent.matches('.dropdown-menu,[role=menu]')) parent.classList.add(`${CLASS}-menu-row`);
        else target.classList.add(`${CLASS}-menu-link`);
        target.after(element);
      } else if (target.closest('td,th') && target.closest('table') && page !== 'problem') mountTaskBadge(target, element);
      else target.after(element);
      target.dataset.novistepsGradeAttached = 'true';
    }
    // One badge per editorial problem title, even when NoviSteps lacks a grade.
    const handledHeadings = new Set();
    if (page === 'editorial') {
      for (const entry of editorialHeadings()) {
        const {heading,link} = entry;
        const id = editorialHeadingId(data,entry);
        insert(heading,id,{inside:true,compact:true,headingLink:link,unresolved:!id});
        handledHeadings.add(heading);
      }
    }
    for (const link of document.querySelectorAll('a[href]')) {
      if ([...handledHeadings].some(heading => heading.contains(link))) continue;
      const target = linkTarget(link, data);
      if (target) insert(link, target.id, target);
    }
    const main = document.querySelector('#main-container');
    if (!main) return;
    if (page === 'problem') {
      const id = taskId(location.href);
      if (id) {
        // AtCoder's individual task heading is commonly a span.h2, not an h2.
        const heading = [...main.querySelectorAll('.h2,h2')].find(el =>
          !el.closest('header,nav,.navbar,#contest-nav-tabs,.nav-tabs,.nav,.dropdown-menu') &&
          !inProblemContent(el) && el.textContent.trim());
        if (heading) insert(heading, id, { inside: true, compact: true });
      }
      const status = problemLimits(main);
      if (!status || !id || status.querySelector(`.${WRAP}`)) return;
      const registered = Object.hasOwn(data.grades,id);
      // Show the same grade or pending placeholder as the other supported locations.
      const info = gradeFor(data,id) ?? { grade:'PENDING', provisional:false, unlisted:!registered };
      const label = document.createElement('span'); label.className=`${WRAP} ${CLASS}-limits-label`;
      label.append(' / NoviSteps grade: ');
      if (info) {
        const limitsBadge = badge(info,data.savedAt,true,id,false);
        limitsBadge.classList.add(`${CLASS}-limits`);
        label.append(limitsBadge);
      }
      status.append(label);
      return;
    }

  }

  function renderSettings() {
    const main = document.querySelector('#main-container');
    if (!main || document.getElementById('novisteps-settings')) return;
    const panel = document.createElement('section');
    panel.id = 'novisteps-settings';
    const head = document.createElement('h2');
    head.className = 'novisteps-settings-heading';
    head.textContent = 'atcoder-novisteps-grade-display';
    panel.setAttribute('aria-labelledby', 'novisteps-settings-title');
    head.id = 'novisteps-settings-title';
    const body = document.createElement('div');
    function row(jp, en) {
      const group = document.createElement('div'); group.className = 'novisteps-settings-row';
      const label = document.createElement('div');
      label.className = 'novisteps-settings-label'; label.textContent = tr(jp,en);
      label.id = `novisteps-settings-group-${body.children.length}`;
      const content = document.createElement('div'); content.className = 'novisteps-settings-fields';
      if (jp || en) { content.setAttribute('role','group'); content.setAttribute('aria-labelledby',label.id); }
      group.append(label,content); body.append(group); return content;
    }
    const options = [
      ['provisional', '投票による暫定グレードを表示（フラスコ）', 'Show provisional vote grades (flask)'],
      ['relative','ユーザー投票による相対評価を表示（-- / - / + / ++）','Show relative community evaluation (-- / - / + / ++)'],
      ['neutral','相対評価の ±0（ふつう）を表示（投票がある問題のみ）','Show neutral relative evaluation (±0) only for tasks with votes'],
      ['vote','グレードのメニューに投票・結果を表示','Show voting and results in grade menu'],
      ['progress','挑戦状況の確認・更新を表示（問題ページとグレードメニュー）','Show progress check and update (problem page and grade menu)'],
    ];
    const fields = new Map();
    // Use the same row and checkbox layout for every setting, including spoiler protection.
    const spoilerField = row('ネタバレ防止','Spoiler protection');
    const spoilerLabel = document.createElement('label'); spoilerLabel.className = 'novisteps-settings-choice';
    const spoiler = document.createElement('input'); spoiler.type = 'checkbox'; spoiler.id = 'novisteps-spoiler'; spoiler.name = 'novisteps-spoiler'; spoiler.checked = settings.spoiler;
    const spoilerText = document.createElement('span'); spoilerText.textContent = tr('画面上のボタンを押した後にグレードが表示されるようにする','Show grades only after pressing the button on the page');
    spoilerLabel.append(spoiler,spoilerText); spoilerField.append(spoilerLabel);
    fields.set('spoiler',spoiler);
    const grades = row('グレード表示','Grade display');
    const features = row('投票・挑戦状況','Voting and progress');
    for (const [key, jp, en] of options) {
      const label = document.createElement('label'); label.className = 'novisteps-settings-choice';
      const input = document.createElement('input'); input.type = 'checkbox'; input.checked = settings[key]; input.name = `novisteps-${key}`;
      const text = document.createElement('span'); text.textContent = tr(jp,en);
      label.append(input,text);
      (['vote','progress'].includes(key) ? features : grades).append(label);
      fields.set(key,input);
    }
    const controls = row('','');
    const reset = document.createElement('button'); reset.type = 'button'; reset.className = 'btn btn-default'; reset.textContent = tr('初期設定に戻す','Reset defaults');
    const status = document.createElement('p'); status.className = 'text-danger novisteps-settings-status'; status.setAttribute('role','status');
    function saveSettings() {
      const next = {}; for (const [key, field] of fields) next[key] = field.checked;
      try { GM_setValue(SETTINGS, next); status.textContent = ''; }
      catch(error) { status.textContent = tr('設定を保存できませんでした。もう一度変更してください。','Could not save settings. Please try changing them again.'); console.warn('[NoviSteps Grade Display] settings:',error); }
    }
    for (const field of fields.values()) field.addEventListener('change',saveSettings);
    reset.addEventListener('click', () => {
      for (const [key, field] of fields) field.checked = DEFAULTS[key];
      saveSettings();
    });
    controls.append(reset,status);
    const cacheRow = row('グレードデータ','Grade data');
    const info = document.createElement('p'); info.className = 'text-muted novisteps-settings-info';
    function updateCacheInfo() {
      const cache = readCache();
      info.textContent = cache ? `${tr('データ取得日時','Data fetched')}: ${new Date(cache.savedAt).toLocaleString(language)} / ${Object.keys(cache.grades).length.toLocaleString(language)} ${tr('問','tasks')}` : tr('データキャッシュなし','No cached data');
    }
    updateCacheInfo();
    const refreshButton = document.createElement('button'); refreshButton.type = 'button'; refreshButton.className = 'btn btn-default';
    refreshButton.textContent = tr('NoviSteps グレードを手動取得','Refresh NoviSteps grades');
    const refreshStatus = document.createElement('p'); refreshStatus.setAttribute('role','status'); refreshStatus.className='novisteps-settings-status';
    refreshButton.addEventListener('click', async () => {
      refreshButton.disabled = true;
      refreshStatus.textContent = tr('取得中…','Loading…');
      try {
        const updated = await refresh(true);
        updateCacheInfo();
        refreshStatus.textContent = `${tr('更新しました','Updated')}: ${Object.keys(updated.grades).length.toLocaleString(language)} ${tr('問','tasks')}. ${tr('次に開く問題ページから反映されます。','Changes apply when you next open a problem page.')}`;
      } catch (error) {
        const until = error.blockedUntil || GM_getValue(SERVER_BACKOFF, 0);
        refreshStatus.textContent = until > Date.now()
          ? `${tr('連続取得の制限中です。次回取得可能日時','Refresh temporarily limited. Next available')}: ${new Date(until).toLocaleString(language)}`
          : tr('取得に失敗しました。以前のキャッシュは保持しています。','Refresh failed. Previous cache was retained.');
      } finally { refreshButton.disabled = false; }
    });
    const help = document.createElement('p'); help.className='text-muted novisteps-settings-help';
    help.textContent=tr('通常は24時間ごとに更新されます。','Data is normally updated every 24 hours.');
    cacheRow.append(info, refreshButton, refreshStatus, help); panel.append(head, body);
    // Upstream inserts an h2, hr, link and .form-horizontal as siblings.
    // Identify its settings by its unique checkbox ID, not by the first form.
    // Both scripts can run in either order; moving the existing panel preserves
    // field values and listeners, without touching the other script's controls.
    function placeSettings() {
      const difficulty = main.querySelector('#hide-difficulty-atcoder-difficulty-display');
      let anchor = difficulty?.closest('.form-horizontal') ?? difficulty?.closest('form');
      if (!anchor) {
        // Also support versions that retain the heading but change the input ID.
        for (const heading of main.querySelectorAll('h2')) {
          if (heading.textContent.trim() !== 'atcoder-difficulty-display') continue;
          for (let sibling = heading.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
            if (sibling === panel) continue;
            if (sibling.matches('h1,h2,.h2') || sibling.querySelector('h1,h2,.h2')) break;
            if (sibling.matches('.form-horizontal,form') || sibling.querySelector('.form-horizontal')) {
              anchor = sibling;
              break;
            }
          }
          if (anchor) break;
        }
      }
      if (!anchor) anchor = main.querySelector('form.form-horizontal') ?? main.querySelector('.form-horizontal');
      if (anchor) {
        // Never insert our independent controls inside a host form.
        anchor = anchor.closest('form') ?? anchor;
        if (anchor !== panel && !panel.contains(anchor) && anchor.nextElementSibling !== panel) anchor.after(panel);
      } else if (!panel.isConnected) main.append(panel);
    }
    placeSettings();
    const placementObserver = new MutationObserver(placeSettings);
    placementObserver.observe(main, {childList:true,subtree:true,attributes:true,attributeFilter:['id','class'],characterData:true});
  }

  async function main() {
    GM_addStyle(STYLE);
    if (/^\/settings(?:\/|$)/.test(location.pathname)) { renderSettings(); return; }
    if (!page || !contestIsOver(contestId, contestEnd())) return;
    if (settings.spoiler) { revealButton(showContestPage); return; }
    await showContestPage();
  }

  async function showContestPage() {
    // Personal reads do not depend on successful refresh of the public grade list.
    const currentId=page==='problem'?taskId(location.href):null;
    if(currentId){
      const cached=readCache();
      if(!cached || Object.hasOwn(cached.grades,currentId) || Date.now()-cached.savedAt>=DAY){
        for(const [kind,enabled] of [['progress',settings.progress],['vote',settings.vote]]){
          if(enabled) void readPersonal(kind,currentId).catch(error=>console.warn(`[NoviSteps Grade Display] ${kind} preload:`,error.message));
        }
      }
    }
    const data = await refresh();
    if (!data && page === 'problem') {
      mountProblemProgress(null);
      const main = document.querySelector('#main-container');
      const status = main && problemLimits(main);
      if (status && !status.querySelector(`.${WRAP}`)) {
        const message = document.createElement('span'); message.className = `${WRAP} ${CLASS}-limits-label`;
        const link = document.createElement('a'); link.href = '/settings#novisteps-settings'; link.textContent = tr('設定から再取得','Refresh in settings');
        message.append(` / ${tr('NoviSteps grade: データ未取得（','NoviSteps grade: Data unavailable (')}`, link, tr('）',')'));
        status.append(message);
      }
    } else if(data) {
      await prepareEditorialTasks(data);
      render(data);
      // Preload the current problem only. Large task/submission lists must not
      // trigger an authenticated request for every link. Those load on open.
      if(currentId && Object.hasOwn(data.grades,currentId)) {
        // Do not wait for the menu to open. A server backoff stops later calls.
        if(settings.progress && !personal.has(personalKey('progress',currentId))) void readPersonal('progress',currentId).catch(()=>{});
        if(settings.vote && !personal.has(personalKey('vote',currentId))) void readPersonal('vote',currentId).catch(()=>{});
      }
      // Comfortable AtCoder and other userscripts can populate the task dropdown later.
      let scheduled=false;
      const observer=new MutationObserver(records=>{
        if(!records.some(r=>{
          const parent=r.target.nodeType===1?r.target:r.target.parentElement;
          if(parent&&(inProblemContent(parent)||parent.closest(`.${WRAP},.${CLASS}-popover,.${CLASS}-progress-inline`)))return false;
          // Some menus insert empty anchors and fill href/text asynchronously.
          if(parent?.closest('a[href]'))return true;
          return [...r.addedNodes].some(n=>n.nodeType===1&&!n.closest(`.${WRAP},.${CLASS}-popover,.${CLASS}-progress-inline`)&&(n.matches('a[href]')||n.querySelector('a[href]')));
        }))return;
        if(scheduled)return;scheduled=true;requestAnimationFrame(()=>{scheduled=false;render(data);});
      });
      observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['href'],characterData:true});
    }
  }

  if(location.origin===BASE){clearLegacyHandoff();if(location.hash.startsWith('#novisteps-worker='))runBackgroundWorker().catch(error=>console.warn('[NoviSteps Grade Display] worker:',error.message));}
  else main().catch(error => console.warn('[NoviSteps Grade Display]', error));
})();
