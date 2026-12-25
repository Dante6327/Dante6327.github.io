(() => {
  'use strict';

  const root = document.getElementById('site-root');
  // 정적 내보내기(GitHub Pages 등): index.html 이 window.CS_STATIC 에 데이터·PDF 의 상대 경로를 넣어 둔다.
  // 이때는 서버 API·백오피스 링크·지원 건을 쓰지 않는다.
  const STATIC = window.CS_STATIC || null;
  let tocObserver = null; // 포트폴리오 목차: 지금 읽는 사례를 표시
  let tocResize = null; // 그림이 늦게 그려져 높이가 바뀌면 고른 사례에 다시 맞춘다
  let tocPin = null; // { id, until }: 목차로 고른 사례. 잠깐 동안 화면 위에 붙잡아 둔다

  // 사용자가 직접 스크롤·키를 쓰면 붙잡기를 푼다
  ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach((t) => window.addEventListener(t, () => { tocPin = null; }, { passive: true, capture: true }));
  const docMap = { resume: '이력서', career: '경력기술서', portfolio: '포트폴리오' };
  const pathDocKey = (() => {
    const p = location.pathname.replace(/\/+$/, '');
    if (p.endsWith('/resume')) return 'resume';
    if (p.endsWith('/career')) return 'career';
    if (p.endsWith('/portfolio')) return 'portfolio';
    return null;
  })();
  const FIXED_DOC_KEY = STATIC?.fixedDoc || window.CS_DOC || (new URLSearchParams(location.search).has('tab') ? null : pathDocKey);
  const IS_STANDALONE = !!FIXED_DOC_KEY && !!docMap[FIXED_DOC_KEY];
  const assetUrl = (u) => {
    const s = String(u || '').trim();
    if (!s) return '';
    if (STATIC?.assetBase && !/^(?:https?:|\/|\.\.?\/|data:|blob:)/i.test(s)) return STATIC.assetBase + s;
    return s;
  };
  const safeHref = (u) => {
    const s = String(u || '').trim();
    if (!s || /^\s*(?:javascript|vbscript|data):/i.test(s)) return '#';
    return s;
  };
  const state = {
    data: null,
    tab: IS_STANDALONE ? docMap[FIXED_DOC_KEY] : '이력서', // '이력서' | '경력기술서' | '포트폴리오'
    jobId: null // ?job=ID: 그 지원 건이 고른 프로젝트로 미리보기
  };
  let mermaidCounter = 0;

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') || 'light';
  }

  function toggleTheme() {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('cs-theme', next);
    const y = window.scrollY; // 테마만 바꾸니 읽던 자리를 지킨다
    render();
    window.scrollTo(0, y);
  }

  // PDF 주소: 지원 건이면 그 건이 고른 프로젝트로 새로 만든 PDF, 아니면 발행해 둔 PDF
  function pdfHref(type) {
    if (STATIC) return STATIC.pdf?.[type] || '';
    return state.jobId ? `/api/jobs/${state.jobId}/pdf/${type}` : `/api/publish/pdf/${type}`;
  }

  // 정적 묶음의 PDF 는 파일 이름이 영문이라, 내려받을 때 한글 이름을 붙인다
  function pdfDownloadAttr(type) {
    const name = STATIC?.pdfNames?.[type];
    return name ? ` download="${esc(name)}"` : '';
  }

  // 푸터 PDF 링크: 단독 문서면 자기 문서 PDF만, 미리보기면 세 문서 링크(주소 없는 것은 제외)
  function footerPdfLinks() {
    const entries = IS_STANDALONE
      ? [[FIXED_DOC_KEY, docMap[FIXED_DOC_KEY]]]
      : [['resume', '이력서'], ['career', '경력기술서'], ['portfolio', '포트폴리오']];
    const links = entries
      .filter(([type]) => pdfHref(type))
      .map(([type, label]) => `<a href="${pdfHref(type)}"${pdfDownloadAttr(type)}>${label}</a>`);
    return links.length ? ` · PDF: ${links.join(' · ')}` : '';
  }

  function tabToPdfType(tab) {
    if (tab === '경력기술서') return 'career';
    if (tab === '포트폴리오') return 'portfolio';
    return 'resume';
  }

  function renderFlowFallbackHtml(code) {
    const lines = String(code || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const nodes = [];
    const seen = new Set();
    const labelMap = {};
    const nodeRe = /([A-Za-z0-9_]+)\s*(?:\["([^"]+)"\]|\[([^\]]+)\]|\("([^"]+)"\)|\(([^)]+)\))?/g;
    for (const line of lines) {
      if (/^(flowchart|graph|%%|style|classDef)/i.test(line)) continue;
      let m;
      while ((m = nodeRe.exec(line)) !== null) {
        const id = m[1];
        if (!id || id === 'LR' || id === 'TD' || id === 'TB') continue;
        const lbl = m[2] || m[3] || m[4] || m[5] || '';
        if (lbl) labelMap[id] = lbl;
        if (!seen.has(id)) {
          seen.add(id);
          nodes.push(id);
        }
      }
    }
    if (nodes.length === 0) {
      return `<pre class="code-snippet" style="margin:8px 0 0;text-align:left;">${esc(code)}</pre>`;
    }
    return `<div class="flow-fallback">${nodes.map((id, idx) => `
      <div class="flow-fallback-node">${esc(labelMap[id] || id)}</div>
      ${idx < nodes.length - 1 ? '<div class="flow-fallback-arrow">↓</div>' : ''}
    `).join('')}</div>`;
  }

  // mermaid.min.js 는 defer 라 site.js 보다 늦게 실행된다. 데이터가 먼저 오면 기다렸다가 그린다
  // (불러오기 실패·5초 초과면 기다리지 않고 글자 흐름도로 그린다).
  let mermaidWait = null;
  function mermaidReady() {
    if (window.mermaid) return Promise.resolve();
    if (!mermaidWait) {
      mermaidWait = new Promise((resolve) => {
        const tag = document.getElementById('mermaid-js');
        if (!tag) { resolve(); return; }
        tag.addEventListener('load', () => resolve(), { once: true });
        tag.addEventListener('error', () => resolve(), { once: true });
        setTimeout(resolve, 5000);
      });
    }
    return mermaidWait;
  }

  async function renderMermaidBlocks(container) {
    const targets = container.querySelectorAll('[data-mermaid-src]');
    if (!targets.length) return;
    await mermaidReady();
    const isDark = currentTheme() === 'dark';

    if (window.mermaid) {
      try {
        window.mermaid.initialize({
          startOnLoad: false,
          theme: isDark ? 'dark' : 'default',
          securityLevel: 'strict',
          flowchart: { htmlLabels: false, curve: 'basis' }
        });
      } catch {}
    }

    for (const el of targets) {
      const code = el.getAttribute('data-mermaid-src') || '';
      if (!code.trim()) continue;
      if (window.mermaid && typeof window.mermaid.render === 'function') {
        try {
          const id = `cs_mmd_${++mermaidCounter}`;
          const { svg } = await window.mermaid.render(id, code);
          el.innerHTML = svg;
          continue;
        } catch {
          // fallback below
        }
      }
      el.innerHTML = renderFlowFallbackHtml(code);
    }
  }

  async function init() {
    const params = new URLSearchParams(location.search);
    if (STATIC?.rootNotice && !params.has('preview') && !params.has('tab') && !IS_STANDALONE) {
      root.innerHTML = `
        <section class="site-card" style="max-width:560px;margin:48px auto;text-align:center;">
          <div class="site-role" style="margin-bottom:8px;">CAREERSTUDIO</div>
          <h1 style="margin:0;font-size:22px;font-weight:800;">문서별 전용 주소를 입력해 주세요</h1>
          <p class="text-body" style="margin:12px 0 0;">채용 제출용으로 이력서·경력기술서·포트폴리오를 각각 독립 주소로 분리해 운영하고 있습니다. 전달받은 전용 URL로 직접 접속해 주세요.</p>
        </section>`;
      return;
    }

    const startTab = params.get('tab');
    if (!IS_STANDALONE && startTab && ['이력서', '경력기술서', '포트폴리오'].includes(startTab)) {
      state.tab = startTab;
    }

    const job = Number(params.get('job'));
    if (!STATIC && !IS_STANDALONE && Number.isInteger(job) && job > 0) state.jobId = job;

    try {
      const apiUrl = STATIC
        ? STATIC.data
        : state.jobId
          ? `/api/site?job=${state.jobId}`
          : (window.CS_FULL ? '/api/site?full=1' : '/api/site');
      const res = await fetch(apiUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.data = await res.json();
      document.title = IS_STANDALONE
        ? `${state.data.name} · ${state.tab}`
        : `${state.data.name} · 이력서 · 경력기술서 · 포트폴리오`;
      if (!IS_STANDALONE && /^#case-\d+$/.test(location.hash)) state.tab = '포트폴리오';
      render();
    } catch (err) {
      root.innerHTML = `<div class="site-card">사이트 데이터를 불러오지 못했습니다: ${esc(err.message)}</div>`;
    }
  }

  function formatPhotoHtml(d) {
    return d.photoUrl
      ? `<img class="ed-photo" src="${esc(assetUrl(d.photoUrl))}" alt="${esc(d.name)} 증명사진">`
      : '';
  }

  function formatContactList(d) {
    const githubClean = (d.githubUrl || 'https://github.com/Dante6327').replace(/^https?:\/\//, '');
    const iconMail = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>';
    const iconPhone = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/></svg>';
    const iconPin = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6-5.2-6-10a6 6 0 1 1 12 0c0 4.8-6 10-6 10z"/><circle cx="12" cy="11" r="2.2"/></svg>';
    const iconCode = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 19c-4.5 1.5-4.5-2.5-6-3m12 6v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/></svg>';
    const rows = [];
    if (d.email) rows.push(`<li>${iconMail}<a href="mailto:${esc(d.email)}">${esc(d.email)}</a></li>`);
    if (d.phone) rows.push(`<li>${iconPhone}<span>${esc(d.phone)}</span></li>`);
    if (d.location) rows.push(`<li>${iconPin}<span>${esc(d.location)}</span></li>`);
    if (d.githubUrl) rows.push(`<li>${iconCode}<a href="${esc(safeHref(d.githubUrl))}" target="_blank" rel="noopener">${esc(githubClean)}</a></li>`);
    return rows.length ? `<ul class="ed-contact">${rows.join('')}</ul>` : '';
  }

  function render() {
    const d = state.data;
    if (!d) return;

    const tabs = ['이력서', '경력기술서', '포트폴리오'];
    const pdfType = tabToPdfType(state.tab);
    const themeIcon = currentTheme() === 'dark' ? '☀' : '☾';
    const pdfIconSvg = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" style="fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round"><path d="M8 2v8M4.5 6.5 8 10l3.5-3.5M3 13h10"></path></svg>';

    let bodyHtml = '';
    if (state.tab === '이력서') {
      bodyHtml = renderResume(d);
    } else if (state.tab === '경력기술서') {
      bodyHtml = renderCareer(d);
    } else {
      bodyHtml = renderPortfolio(d);
    }

    root.classList.toggle('site-wrap-wide', state.tab === '포트폴리오');
    root.classList.toggle('site-wrap-standalone', IS_STANDALONE);

    const backofficeBtn = (STATIC || IS_STANDALONE)
      ? ''
      : `<a href="${state.jobId ? `/#/jobs/${state.jobId}` : '/'}" class="btn-ghost" style="font-size:13px;padding:7px 10px;">${state.jobId ? '← 지원공고' : '← 백오피스'}</a>`;
    const tabBarHtml = IS_STANDALONE
      ? ''
      : `
        <div class="site-tabbar">
          <div class="segmented" role="tablist" aria-label="문서">
            ${tabs.map((label) => `
              <button type="button" role="tab" aria-selected="${state.tab === label ? 'true' : 'false'}" class="seg-btn${state.tab === label ? ' active' : ''}" data-site-tab="${label}">${label}</button>
            `).join('')}
          </div>
          ${pdfHref(pdfType) ? `<a href="${pdfHref(pdfType)}"${pdfDownloadAttr(pdfType)} class="btn-secondary" style="text-decoration:none;">
            ${pdfIconSvg} ${state.tab} PDF
          </a>` : ''}
        </div>`;

    const docHeaderTitle = state.tab === '이력서'
      ? d.name
      : `${state.tab}`;
    const docSubLine = state.tab === '이력서'
      ? d.headline
      : `${d.name} · ${d.roleTitle}`;
    const eyebrowText = state.tab === '이력서'
      ? d.roleTitle
      : state.tab === '경력기술서'
        ? `CAREER DETAILS · ${(d.careerProjects || []).length} PROJECTS`
        : `PORTFOLIO · ${(d.portfolioCases || []).length} CASES`;

    const photoHtml = formatPhotoHtml(d);
    const contactHtml = formatContactList(d);

    root.innerHTML = `
      <div class="${state.tab === '포트폴리오' ? 'ed-portfolio-shell' : 'ed-sheet'}">
        <header class="site-hero ed-hero">
          <div class="ed-hero-top${photoHtml ? ' has-photo' : ''}">
            <div class="ed-hero-identity">
              ${photoHtml}
              <div class="ed-hero-main">
                <div class="site-role ed-eyebrow">${esc(eyebrowText)}</div>
                <h1 class="site-name ed-title">${esc(docHeaderTitle)}</h1>
                ${state.jobId ? '<p class="site-job-note">지원 건 미리보기 · 이 공고에 고른 프로젝트만 보여요</p>' : ''}
                <p class="site-headline ed-subtitle">${esc(docSubLine)}</p>
              </div>
            </div>
            <div class="ed-hero-right">
              ${contactHtml}
              <div class="ed-hero-tools">
                ${backofficeBtn}
                <button type="button" id="site-theme-btn" class="theme-btn ed-theme-btn" aria-label="테마 전환" title="라이트/다크 전환">${themeIcon}</button>
              </div>
            </div>
          </div>
          ${tabBarHtml}
        </header>

        <main class="site-body ed-body">
          ${bodyHtml}
        </main>
      </div>

      <footer class="site-footer">
        CareerStudio · v${d.publishedRevision} · ${esc(d.publishedDateIso)}${footerPdfLinks()}
      </footer>
    `;

    document.getElementById('site-theme-btn').addEventListener('click', toggleTheme);

    root.querySelectorAll('[data-site-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tab = btn.getAttribute('data-site-tab');
        if (location.hash) history.replaceState(null, '', location.pathname + location.search);
        render();
      });
    });

    bindPortfolioToc();
    bindLightbox();
    renderMermaidBlocks(root);
  }

  function bindLightbox() {
    root.querySelectorAll('a.pf-zoom').forEach((a) => {
      a.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        const img = a.querySelector('img');
        const src = a.getAttribute('href') || img?.getAttribute('src');
        if (!src || /^\s*(?:javascript|vbscript|data):/i.test(src)) return;
        let lb = document.getElementById('pf-lightbox');
        if (!lb) {
          lb = document.createElement('div');
          lb.id = 'pf-lightbox';
          lb.className = 'pf-lightbox';
          lb.setAttribute('role', 'dialog');
          lb.setAttribute('aria-modal', 'true');
          lb.setAttribute('aria-label', '이미지 확대 보기');
          lb.innerHTML = `<button type="button" class="pf-lb-close" aria-label="닫기">×</button><img alt="">`;
          document.body.appendChild(lb);
          const close = () => {
            lb.classList.remove('open');
            if ('inert' in root) root.inert = false;
            lb._trigger?.focus?.({ preventScroll: true });
            lb._trigger = null;
          };
          lb._close = close;
          lb.addEventListener('click', (ev) => { if (ev.target === lb || ev.target.closest('.pf-lb-close')) close(); });
          window.addEventListener('keydown', (ev) => {
            if (!lb.classList.contains('open')) return;
            if (ev.key === 'Escape') close();
            if (ev.key === 'Tab') {
              ev.preventDefault();
              lb.querySelector('.pf-lb-close')?.focus();
            }
          });
        }
        lb._trigger = a;
        const lbImg = lb.querySelector('img');
        lbImg.src = src;
        lbImg.alt = img?.alt || '원본 이미지';
        if ('inert' in root) root.inert = true;
        lb.classList.add('open');
        lb.querySelector('.pf-lb-close')?.focus();
      });
    });
  }

  // 포트폴리오 목차: 누르면 그 사례로 스크롤(주소에 #case-NN), 읽는 동안 지금 사례를 표시
  function bindPortfolioToc() {
    if (tocObserver) { tocObserver.disconnect(); tocObserver = null; }
    if (tocResize) { tocResize.disconnect(); tocResize = null; }
    tocPin = null;
    const links = [...root.querySelectorAll('[data-toc-target]')];
    if (!links.length) return;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const setActive = (id) => {
      links.forEach((a) => {
        const on = a.getAttribute('data-toc-target') === id;
        a.classList.toggle('active', on);
        if (on) a.setAttribute('aria-current', 'true');
        else a.removeAttribute('aria-current');
      });
      // 좁은 화면(가로 목차)에서는 지금 항목이 보이게 목차만 옆으로 민다(페이지는 움직이지 않는다)
      const list = root.querySelector('.pf-toc-list');
      const cur = links.find((a) => a.getAttribute('data-toc-target') === id);
      if (list && cur && list.scrollWidth > list.clientWidth) {
        const li = cur.parentElement;
        const left = li.offsetLeft - (list.clientWidth - li.offsetWidth) / 2;
        list.scrollTo({ left: Math.max(0, left), behavior: reduceMotion ? 'auto' : 'smooth' });
      }
    };

    // 고른 사례로 간다. 위쪽 그림이 늦게 그려져 자리가 밀리면 잠깐 동안 다시 맞춘다.
    const goTo = (id, smooth) => {
      const el = document.getElementById(id);
      if (!el) return;
      tocPin = { id, until: Date.now() + 2500 };
      setActive(id);
      el.scrollIntoView({ behavior: smooth && !reduceMotion ? 'smooth' : 'auto', block: 'start' });
    };

    links.forEach((a) => {
      a.addEventListener('click', (e) => {
        const id = a.getAttribute('data-toc-target');
        const el = document.getElementById(id);
        if (!el) return;
        e.preventDefault();
        history.replaceState(null, '', `#${id}`);
        el.focus({ preventScroll: true });
        goTo(id, true);
      });
    });

    const casesBox = root.querySelector('.pf-cases');
    tocResize = new ResizeObserver(() => {
      if (!tocPin) return;
      if (Date.now() > tocPin.until) { tocPin = null; return; }
      const el = document.getElementById(tocPin.id);
      if (!el) return;
      tocPin.until = Math.max(tocPin.until, Date.now() + 800); // 그림이 이어서 그려지면 조금 더 기다린다
      el.scrollIntoView({ behavior: 'auto', block: 'start' });
    });
    if (casesBox) tocResize.observe(casesBox);

    // 화면 위쪽 띠에 들어온 사례를 '지금 읽는 사례'로 본다
    const cases = links.map((a) => document.getElementById(a.getAttribute('data-toc-target'))).filter(Boolean);
    cases.forEach((el) => el.setAttribute('tabindex', '-1'));
    const visible = new Set();
    tocObserver = new IntersectionObserver((entries) => {
      entries.forEach((en) => { if (en.isIntersecting) visible.add(en.target.id); else visible.delete(en.target.id); });
      if (tocPin && Date.now() <= tocPin.until) return; // 목차로 가는 중에는 고른 항목을 그대로 둔다
      const first = cases.find((el) => visible.has(el.id));
      if (first) setActive(first.id);
    }, { rootMargin: '-15% 0px -65% 0px' });
    cases.forEach((el) => tocObserver.observe(el));

    // #case-NN 주소는 처음 열 때만 따른다(테마를 바꿔 다시 그릴 때는 읽던 자리를 지킨다)
    const fromHash = !state.hashHandled && /^#case-\d+$/.test(location.hash) && document.getElementById(location.hash.slice(1));
    state.hashHandled = true;
    if (fromHash) goTo(fromHash.id, false);
    else setActive(cases[0].id);
  }

  // 이력서 요약: 여러 줄(또는 '- '로 시작)이면 불릿 목록, 한 줄이면 그대로
  function summaryHtml(text) {
    const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return '';
    const isList = lines.length > 1 || /^([•·]|[-*]\s)/.test(lines[0]);
    if (!isList) return esc(lines[0]);
    return `<ul class="resume-bullets">${lines.map((l) => `<li>${esc(l.replace(/^([•·]\s*|[-*]\s+)/, ''))}</li>`).join('')}</ul>`;
  }

  function sectionHeadHtml(num, eng, kor, rightText) {
    return `
      <div class="ed-sec-head">
        <div>
          <div class="ed-sec-num">${esc(num)} &nbsp; ${esc(eng)}</div>
          <h2 class="ed-sec-title">${esc(kor)}</h2>
        </div>
        ${rightText ? `<span class="ed-sec-right">${esc(rightText)}</span>` : ''}
      </div>`;
  }

  function groupFlatSkills(items) {
    const buckets = [
      { group: 'Backend', keys: ['C#', 'ASP.NET MVC', 'ASP.NET Core', '.NET', 'Node.js'] },
      { group: 'Database · Cache', keys: ['MS-SQL', 'Stored Procedure', 'Redis', 'SQL', 'MySQL', 'PostgreSQL'] },
      { group: 'Batch · Infra', keys: ['Hangfire', 'AWS S3', 'Docker', 'Nginx'] },
      { group: 'Frontend', keys: ['JavaScript', 'Vue.js', 'Razor', 'HTML/CSS', 'TypeScript'] },
      { group: 'Test · AI', keys: ['Playwright', 'Azure OpenAI', 'Claude Code'] }
    ];
    const used = new Set();
    const out = buckets.map((b) => {
      const matched = items.filter((s) => b.keys.some((k) => k.toLowerCase() === String(s).toLowerCase()));
      matched.forEach((s) => used.add(s));
      return { group: b.group, items: matched };
    }).filter((b) => b.items.length > 0);
    const rest = items.filter((s) => !used.has(s));
    if (rest.length) out.push({ group: 'Other', items: rest });
    return out;
  }

  function calcMonths(period) {
    const m = String(period || '').match(/(\d{4})\.(\d{1,2})\s*~\s*(?:(\d{4})\.(\d{1,2})|재직중|진행중)/);
    if (!m) return 0;
    const sy = Number(m[1]), sm = Number(m[2]);
    let ey, em;
    if (m[3] && m[4]) { ey = Number(m[3]); em = Number(m[4]); }
    else { const now = new Date(); ey = now.getFullYear(); em = now.getMonth() + 1; }
    return Math.max(0, (ey - sy) * 12 + (em - sm) + 1);
  }

  function formatTenure(months) {
    if (!months) return '';
    const y = Math.floor(months / 12), r = months % 12;
    return [y ? `${y}년` : '', r ? `${r}개월` : ''].filter(Boolean).join(' ');
  }

  function renderResume(d) {
    const highlightsHtml = (d.highlights || []).map((h) => {
      const idx = h.indexOf(':');
      if (idx > 0 && idx < 28) {
        return `<div class="rh-card"><div class="rh-card-k">${esc(h.slice(0, idx).trim())}</div><div class="rh-card-v">${esc(h.slice(idx + 1).trim())}</div></div>`;
      }
      return `<div class="rh-card"><div class="rh-card-v">${esc(h)}</div></div>`;
    }).join('');

    const rawGroups = Array.isArray(d.skillGroups) ? d.skillGroups : [{ group: '', items: d.skills || [] }];
    const normalizedGroups = (rawGroups.length === 1 && !rawGroups[0].group)
      ? groupFlatSkills(rawGroups[0].items || [])
      : rawGroups.filter((g) => (g.items || []).length > 0);
    const skillsHtml = normalizedGroups.map((g) => `
      <div class="ed-skill-row">
        <span class="ed-skill-k">${esc(g.group || 'Tech')}</span>
        <div class="ed-skill-chips">${g.items.map((s) => `<span class="ed-chip">${esc(s)}</span>`).join('')}</div>
      </div>`).join('');

    const companyMeta = new Map((d.companies || []).map((c) => [c.name, c]));
    const totalMonths = (d.companies || []).reduce((acc, c) => acc + calcMonths(c.period), 0);
    const totalTenure = formatTenure(totalMonths);

    const companyStripHtml = (d.companies || []).length ? `
      <div class="ed-co-strip">
        ${totalTenure ? `<span class="ed-tenure">총 경력 <b>${esc(totalTenure)}</b></span>` : ''}
        ${(d.companies || []).map((c) => {
          const m = calcMonths(c.period);
          return `<span class="ed-co-pill"><b>${esc(c.name)}</b> ${esc(c.period)}${m ? ` (${esc(formatTenure(m))})` : ''}</span>`;
        }).join('')}
      </div>` : '';

    const sectionHtml = (sec) => {
      const co = companyMeta.get(sec.companyName);
      return `
        <div class="ed-exp-block">
          <div class="ed-exp-left">
            <h3 class="ed-exp-co">${esc(sec.companyName)}</h3>
            ${co?.period ? `<div class="ed-exp-period">${esc(co.period)}</div>` : ''}
            ${co?.role ? `<div class="ed-exp-role">${esc(co.role)}</div>` : ''}
            <p class="ed-exp-desc">${esc(co?.description || sec.subtitle || '')}</p>
          </div>
          <div class="ed-exp-right">
            ${(sec.items || []).map((w) => `
              <article class="ed-proj-item">
                <div class="ed-proj-head">
                  <b class="ed-proj-title">${esc(w.title)}${w.linkUrl ? ` <a class="resume-link" href="${esc(safeHref(w.linkUrl))}" target="_blank" rel="noopener">${esc(w.linkUrl.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</a>` : ''}</b>
                  <span class="ed-proj-period">${esc(w.period)}</span>
                </div>
                <div class="ed-proj-summary">${summaryHtml(w.summary)}</div>
              </article>`).join('')}
          </div>
        </div>`;
    };

    const ai = d.aiSection;
    const aiHtml = ai && (ai.items || []).length > 0 ? `
      <section class="ed-section">
        ${sectionHeadHtml('05', 'AI WORKFLOW', ai.title || 'AI 활용', `${ai.items.length}건`)}
        <div class="ed-exp-block">
          <div class="ed-exp-left">
            <h3 class="ed-exp-co">${esc(ai.title || 'AI 활용')}</h3>
            ${ai.summary ? `<p class="ed-exp-desc">${esc(ai.summary)}</p>` : ''}
          </div>
          <div class="ed-exp-right">
            ${ai.items.map((w) => `
              <article class="ed-proj-item">
                <div class="ed-proj-head">
                  <b class="ed-proj-title">${esc(w.title)}${w.company ? ` <span class="resume-co">${esc(w.company)}</span>` : ''}</b>
                  <span class="ed-proj-period">${esc(w.period)}</span>
                </div>
                <div class="ed-proj-summary">${summaryHtml(w.summary)}</div>
              </article>`).join('')}
          </div>
        </div>
      </section>` : '';

    const sections = d.resumeSections || [];
    const mainSectionsHtml = sections.filter((s) => !s.isSide).map(sectionHtml).join('');
    const sideSectionsHtml = sections.filter((s) => s.isSide).map(sectionHtml).join('');

    const eduHtml = (d.education || []).map((e) => `<li>${esc(e)}</li>`).join('');
    const certLabel = (c) => [c.name, c.issuer, c.date].map((s) => String(s || '').trim()).filter(Boolean).join(' · ');
    const certHtml = (d.certifications || []).map(certLabel).filter(Boolean).map((t) => `<li>${esc(t)}</li>`).join('');
    const eduNum = ai && (ai.items || []).length > 0 ? '06' : '05';
    const eduCertHtml = (eduHtml || certHtml) ? `
      <section class="ed-section">
        ${sectionHeadHtml(eduNum, 'EDUCATION & CERTIFICATIONS', (eduHtml && certHtml) ? '학력 · 자격' : (eduHtml ? '학력 · 교육' : '자격증'))}
        <div class="ed-two-col">
          ${eduHtml ? `<div><h3 class="ed-sub-h">학력 · 교육</h3><ul class="ed-plain-list">${eduHtml}</ul></div>` : ''}
          ${certHtml ? `<div><h3 class="ed-sub-h">자격증</h3><ul class="ed-plain-list">${certHtml}</ul></div>` : ''}
        </div>
      </section>` : '';

    return `
      <section class="ed-section">
        ${sectionHeadHtml('01', 'ABOUT', '소개')}
        <p class="ed-intro-p">${esc(d.intro)}</p>
      </section>
      ${highlightsHtml ? `
        <section class="ed-section">
          ${sectionHeadHtml('02', 'HIGHLIGHTS', '주요 성과')}
          <div class="rh-grid-2x2">${highlightsHtml}</div>
        </section>` : ''}
      ${skillsHtml ? `
        <section class="ed-section">
          ${sectionHeadHtml('03', 'SKILLS', '기술스택')}
          <div class="ed-skills">${skillsHtml}</div>
        </section>` : ''}
      ${(mainSectionsHtml || sideSectionsHtml) ? `
        <section class="ed-section">
          ${sectionHeadHtml('04', 'WORK EXPERIENCE', '경력 및 주요 프로젝트', totalTenure ? `총 ${totalTenure}` : '')}
          ${companyStripHtml}
          ${mainSectionsHtml}
          ${sideSectionsHtml}
        </section>` : '<section class="ed-section text-muted" style="text-align:center;">아직 이력서에 포함된 프로젝트가 없습니다.</section>'}
      ${aiHtml}
      ${eduCertHtml}
    `;
  }

  // 경력기술서 한 칸: 수평 구분 4줄(담당 범위 · 문제 · 의사결정 · 성과·결과) + 기술 칩
  function careerRowsHtml(p) {
    const outs = p.outcomes || [];
    const outHtml = outs.length === 1
      ? `<p style="margin:0;">${esc(outs[0])}</p>`
      : outs.length > 1
        ? `<ul class="career-outcomes">${outs.map((o) => `<li>${esc(o)}</li>`).join('')}</ul>`
        : '';
    return `
      <div class="ed-kv-table">
        <div class="ed-kv-row"><div class="ed-kv-k">담당 범위</div><div class="ed-kv-v">${esc(p.role)}</div></div>
        ${p.problem ? `<div class="ed-kv-row"><div class="ed-kv-k">문제</div><div class="ed-kv-v">${esc(p.problem)}</div></div>` : ''}
        ${p.judgment ? `<div class="ed-kv-row"><div class="ed-kv-k">의사결정</div><div class="ed-kv-v">${esc(p.judgment)}</div></div>` : ''}
        ${outHtml ? `<div class="ed-kv-row ed-kv-result"><div class="ed-kv-k">성과 · 결과</div><div class="ed-kv-v">${outHtml}</div></div>` : ''}
      </div>`;
  }

  function renderCareer(d) {
    const companiesHtml = (d.companies || []).map((c) => `
      <div class="ed-co-card">
        <div class="ed-co-card-name">${esc(c.name)}</div>
        <div class="ed-co-card-period">${esc(c.period)}</div>
        <div class="ed-co-card-desc">${esc(c.role)}<br>${esc(c.description)}</div>
      </div>`).join('');

    const projList = d.careerProjects || [];
    const itemHtml = (p) => {
      const chips = String(p.tech || '').split(',').map((t) => t.trim()).filter(Boolean);
      return `
        <article class="ed-career-case">
          <div class="ed-career-head">
            <span class="ed-career-idx">${String(p.index).padStart(2, '0')}</span>
            <h3 class="ed-career-title">${esc(p.title)}</h3>
            <span class="ed-proj-period">${esc(p.period)}</span>
          </div>
          ${chips.length ? `<div class="ed-skill-chips" style="margin:6px 0 12px 34px;">${chips.map((t) => `<span class="ed-chip">${esc(t)}</span>`).join('')}</div>` : ''}
          ${careerRowsHtml(p)}
        </article>`;
    };

    const projHtml = projList.length > 0
      ? projList.map(itemHtml).join('')
      : '<p class="text-muted" style="margin:8px 0 0;">아직 경력기술서에 포함된 프로젝트가 없습니다.</p>';

    const aiList = d.aiCareerProjects || [];
    const aiCareerHtml = aiList.length > 0 ? `
      <section class="ed-section">
        ${sectionHeadHtml('03', 'AI WORKFLOW', 'AI 활용', `${aiList.length}건`)}
        <div>${aiList.map(itemHtml).join('')}</div>
      </section>` : '';

    return `
      <section class="ed-section">
        <p class="ed-intro-p" style="margin-bottom:18px;">${esc(d.careerPositioning)}</p>
        <div class="ed-co-grid">${companiesHtml}</div>
      </section>
      <section class="ed-section">
        ${sectionHeadHtml('02', 'PROJECTS', '주요 프로젝트 경력', `총 ${projList.length}건`)}
        <div>${projHtml}</div>
      </section>
      ${aiCareerHtml}
    `;
  }

  // 포트폴리오 한 사례를 이야기 순서로: 단계(beat)마다 글 바로 아래에 그 단계의 그림을 둔다.
  //   첫 단계 아래 = 개선 전 구조도 + BEFORE 이미지
  //   끝에서 두 번째 단계 아래(단계가 2개면 마지막 단계) = 개선 후 구조도
  //   마지막 단계 아래 = 화면 전·후 비교 · 막대 차트 · 나머지 이미지
  //   단계가 0~1개면 글 다음에 그림을 모두 차례로(v.all).
  // 백오피스 미리보기(app.js)와 PDF(PublishPdfService.RenderPrintHtml)도 같은 순서다.
  // beats: [{ stage, text, body }] / v: 자리별 그림 HTML { before, after, result, all }
  function storyHtml(beats, v) {
    const n = beats.length;
    const figs = beats.map(() => '');
    if (n >= 2) {
      figs[0] += v.before;
      figs[n >= 3 ? n - 2 : n - 1] += v.after;
      figs[n - 1] += v.result;
    }
    const steps = beats.map((b, i) => {
      const label = String(b.stage || '').replace(/^\s*\d+\s*[.)]\s*/, '').trim();
      const beatFig = beatDiagramHtml(b, i) + figs[i];
      return `
        <li class="pf-step">
          <span class="pf-step-num" aria-hidden="true">${i + 1}</span>
          ${label ? `<span class="pf-step-label">${esc(label)}</span>` : ''}
          <h3 class="pf-step-head">${esc(b.text)}</h3>
          ${b.body ? `<p class="pf-step-body">${esc(b.body)}</p>` : ''}
          ${beatFig ? `<div class="pf-figs">${beatFig}</div>` : ''}
        </li>`;
    }).join('');
    const tail = n < 2 && v.all ? `<div class="pf-figs">${v.all}</div>` : '';
    return (n ? `<ol class="pf-story">${steps}</ol>` : '') + tail;
  }

  function beatDiagramHtml(b, i) {
    const src = (b?.mermaid || '').trim();
    if (!src) return '';
    const tag = (b.diagramTag || '').trim() || (i === 0 ? 'BEFORE' : 'AFTER');
    const isAfter = !/^BEFORE\b/i.test(tag);
    return archFigHtml(isAfter, `<div class="mermaid-out" data-mermaid-src="${esc(src)}"></div>`, b.diagramTitle || '', b.diagramCaption || '', tag);
  }

  // 구조도 한쪽(개선 전 또는 후). inner가 비면 그리지 않는다.
  function archFigHtml(isAfter, inner, title, caption, tagText) {
    if (!inner) return '';
    const badge = (tagText || '').trim() || (isAfter ? 'AFTER' : 'BEFORE');
    return `
      <figure class="pf-fig">
        <div class="pf-fig-head">
          <span class="pill ${isAfter ? 'pill-blue' : 'pill-gray'}" style="font-size:11px;">${esc(badge)}</span>
          ${title ? `<span class="pf-fig-title">${esc(title)}</span>` : ''}
        </div>
        <div class="arch-pane pf-arch${isAfter ? ' after' : ''}">${inner}</div>
        ${caption ? `<figcaption class="pf-fig-cap">${esc(caption)}</figcaption>` : ''}
      </figure>`;
  }

  // 사례 번호로 만든 앵커 id (공유 링크 /site#case-03)
  const caseAnchor = (i) => `case-${String(i + 1).padStart(2, '0')}`;

  function renderPortfolio(d) {
    const cases = d.portfolioCases || [];
    if (cases.length === 0) {
      return '<section class="site-card text-muted" style="text-align:center;">포트폴리오에 포함된 프로젝트가 아직 없습니다. 백오피스에서 프로젝트를 등록하고 포트폴리오에 포함해 보세요.</section>';
    }

    const scaleHtml = (d.scaleChips || []).map((c) => `
      <span class="pill pill-gray" style="padding:5px 12px;font-weight:500;">${esc(c.label)} <b class="text-strong">${esc(c.value)}</b></span>`).join('');

    // 목차: 프로젝트 이름(짧은 이름)을 먼저, 대표 수치는 작게. 사이드 프로젝트가 섞이면 묶음 제목을 단다.
    const hasSide = cases.some((c) => c.isSide) && cases.some((c) => !c.isSide);
    let lastSide = null;
    const tocItems = cases.map((c, i) => {
      const group = hasSide && c.isSide !== lastSide ? `<li class="pf-toc-group" aria-hidden="true">${c.isSide ? '사이드 프로젝트' : '회사 프로젝트'}</li>` : '';
      lastSide = c.isSide;
      const name = c.shortLabel || c.title;
      return `${group}
        <li>
          <a class="pf-toc-link" href="#${caseAnchor(i)}" data-toc-target="${caseAnchor(i)}" title="${esc(c.title)}">
            <span class="pf-toc-num">${esc(c.index)}</span>
            <span class="pf-toc-text">
              <span class="pf-toc-name">${esc(name)}</span>
              ${c.kpi ? `<span class="pf-toc-kpi">${esc(c.kpi)}</span>` : ''}
            </span>
          </a>
        </li>`;
    }).join('');

    return `
      <div class="pf-layout">
        <nav class="pf-toc" aria-label="포트폴리오 목차">
          <p class="pf-toc-title">사례 ${cases.length}개</p>
          <ol class="pf-toc-list">${tocItems}</ol>
        </nav>
        <div class="pf-cases">
          ${scaleHtml ? `<section class="site-card"><div style="display:flex;flex-wrap:wrap;gap:8px;">${scaleHtml}</div></section>` : ''}
          ${cases.map((c, i) => renderCase(c, caseAnchor(i))).join('')}
        </div>
      </div>
    `;
  }

  function renderCase(cur, anchorId) {
    // 구조도: 개선 전·후를 나눠 각 단계 아래에 둔다. 제목은 먼저 나오는 그림에, 설명은 나중 그림에 한 번씩.
    const ad = cur.archDiagram;
    let archBefore = '';
    let archAfter = '';
    if (ad) {
      const upload = ad.mode === 'upload' && (ad.beforeUrl || ad.afterUrl);
      const beforeInner = upload
        ? (ad.beforeUrl ? `<img src="${esc(assetUrl(ad.beforeUrl))}" alt="개선 전 아키텍처" loading="lazy">` : '')
        : (ad.beforeMermaid ? `<div class="mermaid-out" data-mermaid-src="${esc(ad.beforeMermaid)}"></div>` : '');
      const afterInner = upload
        ? (ad.afterUrl ? `<img src="${esc(assetUrl(ad.afterUrl))}" alt="개선 후 아키텍처" loading="lazy">` : '')
        : (ad.afterMermaid ? `<div class="mermaid-out" data-mermaid-src="${esc(ad.afterMermaid)}"></div>` : '');
      const title = ad.title || '아키텍처 · 동작 흐름 (B&A)';
      archBefore = archFigHtml(false, beforeInner, title, afterInner ? '' : ad.caption);
      archAfter = archFigHtml(true, afterInner, beforeInner ? '' : title, ad.caption);
    }

    let barsHtml = '';
    if (cur.bars && cur.bars.length > 0) {
      const maxVal = Math.max(0.0001, ...cur.bars.map((b) => Number(b.numeric) || 0));
      barsHtml = `
        <figure class="bar-box">
          <figcaption class="text-muted" style="font-size:13px;">${esc(cur.barCaption || '개선 전 · 후 비교')}</figcaption>
          ${cur.bars.map((b) => {
            const pct = Math.max(3, Math.round((Number(b.numeric) || 0) / maxVal * 100));
            const bg = b.isAfter ? 'var(--btn-primary)' : 'var(--bar-before)';
            return `
              <div class="bar-row">
                <span class="bar-label">${esc(b.label)}</span>
                <span class="bar-track"><span class="bar-fill" style="width:${pct}%;background:${bg};"></span></span>
                <span class="bar-val">${esc(b.valueText)}</span>
              </div>`;
          }).join('')}
        </figure>`;
    }

    const screenPairsHtml = (cur.screenPairs || []).map((pair) => `
      <figure class="pf-fig">
        <div class="pf-pair">
          ${pair.beforeUrl ? `<div class="gallery-item"><span class="pill pill-gray" style="font-size:11px;">BEFORE</span><a class="pf-zoom" href="${esc(assetUrl(pair.beforeUrl))}" target="_blank" rel="noopener" aria-label="원본 크기로 보기"><img src="${esc(assetUrl(pair.beforeUrl))}" alt="개선 전 화면" loading="lazy"></a></div>` : ''}
          ${pair.afterUrl ? `<div class="gallery-item accent"><span class="pill pill-blue" style="font-size:11px;">AFTER</span><a class="pf-zoom" href="${esc(assetUrl(pair.afterUrl))}" target="_blank" rel="noopener" aria-label="원본 크기로 보기"><img src="${esc(assetUrl(pair.afterUrl))}" alt="개선 후 화면" loading="lazy"></a></div>` : ''}
        </div>
        ${pair.caption ? `<figcaption class="pf-fig-cap">${esc(pair.caption)}</figcaption>` : ''}
      </figure>`).join('');

    const galleryHtml = (imgs) => imgs.length ? `
      <div class="pf-gallery">
        ${imgs.map((img) => `
          <figure class="gallery-item${img.roleTag === 'AFTER' ? ' accent' : ''}">
            ${img.roleTag ? `<span class="pill ${img.roleTag === 'AFTER' ? 'pill-blue' : 'pill-gray'}" style="font-size:11px;">${esc(img.roleTag)}</span>` : ''}
            <a class="pf-zoom" href="${esc(assetUrl(img.url))}" target="_blank" rel="noopener" aria-label="원본 크기로 보기"><img src="${esc(assetUrl(img.url))}" alt="${esc(img.caption)}" loading="lazy"></a>
            ${img.caption ? `<figcaption class="pf-fig-cap">${esc(img.caption)}</figcaption>` : ''}
          </figure>`).join('')}
      </div>` : '';
    const images = cur.images || [];
    const beforeImages = images.filter((img) => img.roleTag === 'BEFORE');
    const otherImages = images.filter((img) => img.roleTag !== 'BEFORE');

    const hasBeatDiagrams = (cur.beats || []).some((b) => (b.mermaid || '').trim());
    const railHtml = hasBeatDiagrams
      ? `<ol class="pf-rail" aria-label="고도화 단계 요약">${(cur.beats || []).map((b, i) => {
          const tag = (b.diagramTag || '').trim() || (i === (cur.beats.length - 1) ? 'RESULT' : (i === 0 ? 'BEFORE' : `AFTER ${i}`));
          const cls = /^BEFORE/i.test(tag) ? 'is-before' : /^RESULT/i.test(tag) ? 'is-result' : 'is-after';
          const shortT = String(b.text || '').split('·')[0].trim();
          return `<li class="pf-rail-node ${cls}"><b>${esc(tag)}</b><span>${esc(shortT)}</span></li>`;
        }).join('')}</ol>`
      : '';
    const storyBodyHtml = storyHtml(cur.beats || [], {
      before: (hasBeatDiagrams ? '' : archBefore) + galleryHtml(beforeImages),
      after: hasBeatDiagrams ? '' : archAfter,
      result: screenPairsHtml + barsHtml + galleryHtml(otherImages),
      all: (hasBeatDiagrams ? '' : archBefore + archAfter) + screenPairsHtml + barsHtml + galleryHtml(images)
    });

    return `
      <article class="site-card pf-case ed-pf-case" id="${anchorId}" aria-labelledby="${anchorId}-title">
        <div class="ed-pf-num">${esc(cur.index)}</div>
        <h2 id="${anchorId}-title" class="ed-pf-title">${esc(cur.title)}</h2>
        <div class="pf-pills" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;">
          <span class="ed-chip">${esc(cur.period)}</span>
          <span class="ed-chip">${esc(cur.role)}</span>
          <span class="ed-chip ed-chip-blue">${esc(cur.jdTag)}</span>
          <span class="ed-chip ed-chip-ok">${esc(cur.statusTag)}</span>
        </div>
        <p class="text-body" style="margin:14px 0 0;max-width:860px;">${esc(cur.summary)}</p>

        ${cur.numbers?.length ? `
          <div class="kpi-cards">
            ${cur.numbers.map((m) => `<div class="kpi-card"><b>${esc(m.value)}</b><span>${esc(m.label)}</span></div>`).join('')}
          </div>` : ''}

        ${railHtml}
        ${storyBodyHtml}

        ${cur.tech ? `<p class="text-muted" style="margin:18px 0 0;font-size:13px;">기술 · ${esc(cur.tech)}</p>` : ''}
      </article>
    `;
  }

  init();
})();
