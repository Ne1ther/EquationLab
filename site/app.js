import { I18N } from './data/i18n.js';
import {
  FORMULA_PRESETS,
  NUMBER_FORMATS,
  SHORTCUTS,
  CLI_SNIPPETS,
  AI_CLIENTS,
  TROUBLESHOOT_NODES,
  RELEASES,
  DOC_LINKS,
} from './data/content.js';

const HERO_TABS = {
  dark: { src: 'assets/workbench-dark-0.9.4.jpg', captionKey: 'hero.captionDark' },
  light: { src: 'assets/workbench-light-0.9.4.jpg', captionKey: 'hero.captionLight' },
  ribbon: { src: 'assets/word-ribbon.png', captionKey: 'hero.captionRibbon' },
  ai: { src: 'assets/ai-integration.png', captionKey: 'hero.captionAi' },
  export: { src: 'assets/export-image.png', captionKey: 'hero.captionExport' },
};

const state = {
  lang: getInitialLang(),
  theme: document.documentElement.dataset.theme || 'light',
  heroTab: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  heroTabUserLocked: false,
  compareMode: 'slider',
  compareRight: 'oss',
  sliderPos: 50,
  presetId: FORMULA_PRESETS[0].id,
  formulaScale: 1,
  highlightDisc: true,
  limitsAbove: true,
  numFmtId: NUMBER_FORMATS[0].id,
  shortcutFilter: 'all',
  shortcutQuery: '',
  cliTab: 'desktop',
  wizardId: TROUBLESHOOT_NODES[1].id,
  releaseFilter: 'all',
};

function getInitialLang() {
  try {
    const saved = localStorage.getItem('eq-lang');
    if (saved === 'zh' || saved === 'en') return saved;
  } catch (_) {}
  return navigator.language && navigator.language.toLowerCase().startsWith('en') ? 'en' : 'zh';
}

function t(path) {
  const parts = path.split('.');
  let cur = I18N[state.lang];
  for (const p of parts) {
    if (cur == null) return '';
    cur = cur[p];
  }
  return cur ?? '';
}

async function copyText(text, btn) {
  let ok = false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch (_) {}
  if (!ok) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      ok = document.execCommand('copy');
    } catch (_) {}
    document.body.removeChild(ta);
  }
  if (btn) {
    const prev = btn.textContent;
    btn.textContent = t('playground.copied');
    btn.classList.add('is-copied');
    clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => {
      btn.classList.remove('is-copied');
      if (btn.dataset.i18n) {
        btn.textContent = t(btn.dataset.i18n);
      } else {
        btn.textContent = prev;
      }
    }, 1500);
  }
}

/* ---------- Theme & Language ---------- */
function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem('eq-theme', theme);
  } catch (_) {}
  if (!state.heroTabUserLocked && (state.heroTab === 'dark' || state.heroTab === 'light')) {
    state.heroTab = theme === 'dark' ? 'dark' : 'light';
    renderHeroShowcase();
  }
}

function applyLang(lang) {
  state.lang = lang;
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  try {
    localStorage.setItem('eq-lang', lang);
  } catch (_) {}

  document.title = t('pageTitle');
  const metaDesc = document.querySelector('meta[name="description"]');
  if (metaDesc) metaDesc.setAttribute('content', t('pageDesc'));

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const val = t(el.dataset.i18n);
    if (typeof val === 'string') el.textContent = val;
  });

  const langBtn = document.getElementById('langToggle');
  if (langBtn) {
    langBtn.textContent = t('nav.langToggle');
    langBtn.setAttribute('aria-label', t('nav.langAria'));
  }
  const themeBtn = document.getElementById('themeToggle');
  if (themeBtn) themeBtn.setAttribute('aria-label', t('nav.themeAria'));
  const menuBtn = document.getElementById('menuToggle');
  if (menuBtn) menuBtn.setAttribute('aria-label', t('nav.menuAria'));

  const scSearch = document.getElementById('shortcutSearch');
  if (scSearch) scSearch.placeholder = t('playground.searchPlaceholder');

  renderPillarsLists();
  renderHeroShowcase();
  renderComparisonState();
  renderFontsSteps();
  renderPresetPills();
  renderPlayground();
  renderShortcuts();
  renderCliSnippet();
  renderClientsTable();
  renderInstallSteps();
  renderWizard();
  renderDocLinks();
  renderReleases();
}

/* ---------- Hero Showcase ---------- */
function renderHeroShowcase() {
  const conf = HERO_TABS[state.heroTab] || HERO_TABS.dark;
  const img = document.getElementById('heroImage');
  const cap = document.getElementById('heroCaption');
  if (img) {
    img.src = conf.src;
    img.alt = t(conf.captionKey);
  }
  if (cap) cap.textContent = t(conf.captionKey);

  document.querySelectorAll('[data-hero-tab]').forEach((btn) => {
    const active = btn.dataset.heroTab === state.heroTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
}

function renderPillarsLists() {
  [1, 2, 3].forEach((idx) => {
    const ul = document.getElementById(`pillarPoints${idx}`);
    const items = t(`pillars.p${idx}Points`);
    if (!ul || !Array.isArray(items)) return;
    ul.innerHTML = items.map((item) => `<li>${escapeHtml(item)}</li>`).join('');
  });
}

/* ---------- Comparison Slider ---------- */
function renderComparisonState() {
  const sliderPanel = document.getElementById('compareSliderPanel');
  const p3 = document.getElementById('compare3WayPanel');
  const p4 = document.getElementById('compare4WayPanel');
  const targetWrap = document.getElementById('compareTargetWrap');

  if (sliderPanel) sliderPanel.hidden = state.compareMode !== 'slider';
  if (p3) p3.hidden = state.compareMode !== '3way';
  if (p4) p4.hidden = state.compareMode !== '4way';
  if (targetWrap) targetWrap.hidden = state.compareMode !== 'slider';

  document.querySelectorAll('[data-compare-mode]').forEach((btn) => {
    const active = btn.dataset.compareMode === state.compareMode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  document.querySelectorAll('[data-compare-right]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.compareRight === state.compareRight);
  });

  const rightImg = document.getElementById('baRightImg');
  const rightLabel = document.getElementById('baRightLabel');
  if (rightImg) {
    rightImg.src =
      state.compareRight === 'userfonts'
        ? 'assets/compare-userfonts-grid.png'
        : 'assets/compare-oss-grid.png';
  }
  if (rightLabel) {
    rightLabel.textContent =
      state.compareRight === 'userfonts'
        ? t('comparison.rightBadgeUser')
        : t('comparison.rightBadgeOss');
  }
}

function initCompareSlider() {
  const slider = document.getElementById('baSlider');
  if (!slider) return;

  const updatePos = (pct) => {
    const clamped = Math.max(5, Math.min(95, pct));
    state.sliderPos = clamped;
    slider.style.setProperty('--pos', `${clamped}%`);
    slider.setAttribute('aria-valuenow', String(Math.round(clamped)));
  };

  const setFromClientX = (clientX) => {
    const rect = slider.getBoundingClientRect();
    if (!rect.width) return;
    updatePos(((clientX - rect.left) / rect.width) * 100);
  };

  let dragging = false;
  slider.addEventListener('pointerdown', (e) => {
    dragging = true;
    slider.setPointerCapture(e.pointerId);
    setFromClientX(e.clientX);
  });
  slider.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    setFromClientX(e.clientX);
  });
  slider.addEventListener('pointerup', (e) => {
    dragging = false;
    if (slider.hasPointerCapture(e.pointerId)) slider.releasePointerCapture(e.pointerId);
  });
  slider.addEventListener('pointercancel', () => {
    dragging = false;
  });
  slider.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      updatePos(state.sliderPos - 5);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      updatePos(state.sliderPos + 5);
    }
  });
}

function renderFontsSteps() {
  const ol = document.getElementById('fontsStepsList');
  const steps = t('comparison.fontsSteps');
  if (!ol || !Array.isArray(steps)) return;
  ol.innerHTML = steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('');
}

/* ---------- Offline Formula Playground ---------- */
function renderPresetPills() {
  const wrap = document.getElementById('presetPills');
  if (!wrap) return;
  wrap.innerHTML = FORMULA_PRESETS.map((p) => {
    const active = p.id === state.presetId;
    return `<button type="button" class="preset-btn${active ? ' is-active' : ''}" role="tab" aria-selected="${active}" data-preset-id="${p.id}">${escapeHtml(p.title[state.lang])}</button>`;
  }).join('');
}

function renderPlayground() {
  const preset = FORMULA_PRESETS.find((p) => p.id === state.presetId) || FORMULA_PRESETS[0];
  const opts = { highlight: state.highlightDisc, limitsAbove: state.limitsAbove };

  const titleEl = document.getElementById('presetTitle');
  const badgeEl = document.getElementById('presetBadge');
  const descEl = document.getElementById('presetDesc');
  const mathOut = document.getElementById('mathOutput');
  const eqNum = document.getElementById('mathEqNum');
  const refPrev = document.getElementById('mathRefPreview');
  const mtefEl = document.getElementById('mtefMeta');
  const latexEl = document.getElementById('latexOutput');
  const cliEl = document.getElementById('cliOutput');
  const dynWrap = document.getElementById('dynamicControls');

  if (titleEl) titleEl.textContent = preset.title[state.lang];
  if (badgeEl) badgeEl.textContent = preset.badge[state.lang];
  if (descEl) descEl.textContent = preset.desc[state.lang];

  // Dynamic controls per formula
  if (dynWrap) {
    let html = '';
    if (preset.controls.includes('color')) {
      html += `<button type="button" class="toggle-chip${state.highlightDisc ? ' is-on' : ''}" id="toggleColorChip">${escapeHtml(t('playground.optionColor'))}</button>`;
    }
    if (preset.controls.includes('limits')) {
      const label = state.limitsAbove ? t('playground.optionLimits') : t('playground.optionLimitsRight');
      html += `<button type="button" class="toggle-chip${state.limitsAbove ? ' is-on' : ''}" id="toggleLimitsChip">${escapeHtml(label)}</button>`;
    }
    if (preset.controls.includes('numfmt')) {
      html += NUMBER_FORMATS.map((nf) => {
        const active = nf.id === state.numFmtId;
        return `<button type="button" class="toggle-chip${active ? ' is-on' : ''}" data-numfmt="${nf.id}">${escapeHtml(nf.template)} → ${escapeHtml(nf.preview)}</button>`;
      }).join('');
    }
    dynWrap.innerHTML = html;
  }

  if (mathOut) {
    mathOut.style.setProperty('--math-scale', String(state.formulaScale));
    mathOut.innerHTML = preset.getMathML(opts);
  }

  if (preset.id === 'numbering') {
    const nf = NUMBER_FORMATS.find((n) => n.id === state.numFmtId) || NUMBER_FORMATS[0];
    if (eqNum) {
      eqNum.hidden = false;
      eqNum.textContent = nf.preview;
    }
    if (refPrev) {
      refPrev.hidden = false;
      const bodyRef = state.lang === 'en'
        ? `Word body REF field preview: “By energy–momentum conservation, <span class="math-ref-badge">${escapeHtml(nf.refEn)}</span>.”`
        : `Word 正文 REF 交叉引用预览：「由相对论能量—动量关系可知，<span class="math-ref-badge">${escapeHtml(nf.refZh)}</span>。」`;
      refPrev.innerHTML = bodyRef;
    }
  } else {
    if (eqNum) eqNum.hidden = true;
    if (refPrev) refPrev.hidden = true;
  }

  const latex = preset.getLatex(opts);
  const cli = preset.cliTemplate(latex);
  if (mtefEl) mtefEl.textContent = preset.mtefMeta[state.lang];
  if (latexEl) latexEl.textContent = latex;
  if (cliEl) cliEl.textContent = cli;
}

/* ---------- Shortcuts ---------- */
function renderShortcuts() {
  const grid = document.getElementById('shortcutsGrid');
  const empty = document.getElementById('shortcutsEmpty');
  if (!grid) return;

  const q = state.shortcutQuery.trim().toLowerCase();
  const list = SHORTCUTS.filter((sc) => {
    if (state.shortcutFilter !== 'all' && sc.category !== state.shortcutFilter) return false;
    if (!q) return true;
    return (
      sc.zh.toLowerCase().includes(q) ||
      sc.en.toLowerCase().includes(q) ||
      sc.keys.join(' ').toLowerCase().includes(q)
    );
  });

  if (empty) empty.hidden = list.length > 0;
  grid.innerHTML = list
    .map(
      (sc) => `<div class="shortcut-card">
        <div class="shortcut-left">
          <div class="shortcut-keys">${sc.keys.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join('')}</div>
          <div class="shortcut-label">${escapeHtml(sc[state.lang])}</div>
        </div>
        <div class="shortcut-glyph" aria-hidden="true">${escapeHtml(sc.preview)}</div>
      </div>`
    )
    .join('');

  document.querySelectorAll('[data-sc-filter]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.scFilter === state.shortcutFilter);
  });
}

/* ---------- CLI & AI Clients ---------- */
function renderCliSnippet() {
  const code = document.getElementById('cliSnippetCode');
  const bundle = CLI_SNIPPETS[state.cliTab] || CLI_SNIPPETS.desktop;
  if (code) code.textContent = bundle[state.lang];

  document.querySelectorAll('[data-cli-tab]').forEach((btn) => {
    const active = btn.dataset.cliTab === state.cliTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
}

function renderClientsTable() {
  const tbody = document.getElementById('clientsTableBody');
  if (!tbody) return;
  tbody.innerHTML = AI_CLIENTS.map(
    (c) => `<tr>
      <td>${escapeHtml(c.name)}</td>
      <td>${escapeHtml(c.setup[state.lang])}</td>
      <td><code>${escapeHtml(c.invoke[state.lang])}</code></td>
    </tr>`
  ).join('');
}

/* ---------- Docs & Troubleshooting ---------- */
function renderInstallSteps() {
  const grid = document.getElementById('installStepsGrid');
  const steps = t('docs.installSteps');
  if (!grid || !Array.isArray(steps)) return;
  grid.innerHTML = steps
    .map(
      (s) => `<div class="install-step-card">
        <div class="step-num">STEP ${escapeHtml(s.step)}</div>
        <h4>${escapeHtml(s.title)}</h4>
        <p>${escapeHtml(s.body)}</p>
      </div>`
    )
    .join('');
}

function renderWizard() {
  const listEl = document.getElementById('wizardSymptoms');
  const node = TROUBLESHOOT_NODES.find((n) => n.id === state.wizardId) || TROUBLESHOOT_NODES[0];

  if (listEl) {
    listEl.innerHTML = TROUBLESHOOT_NODES.map((n) => {
      const active = n.id === node.id;
      return `<button type="button" class="symptom-btn${active ? ' is-active' : ''}" role="tab" aria-selected="${active}" data-wizard-id="${n.id}">
        <span class="symptom-tag">${escapeHtml(n.tag[state.lang])}</span>
        <span class="symptom-text">${escapeHtml(n.symptom[state.lang])}</span>
      </button>`;
    }).join('');
  }

  const tagEl = document.getElementById('wizardTag');
  const titleEl = document.getElementById('wizardSymptomTitle');
  const stepsEl = document.getElementById('wizardStepsList');
  const boundaryEl = document.getElementById('wizardBoundaryText');

  if (tagEl) tagEl.textContent = node.tag[state.lang];
  if (titleEl) titleEl.textContent = node.symptom[state.lang];
  if (stepsEl) {
    stepsEl.innerHTML = node.steps[state.lang].map((s) => `<li>${escapeHtml(s)}</li>`).join('');
  }
  if (boundaryEl) boundaryEl.textContent = node.boundary[state.lang];
}

function renderDocLinks() {
  const list = document.getElementById('docLinksList');
  if (!list) return;
  list.innerHTML = DOC_LINKS.map(
    (d) => `<a class="doc-link-item" href="${d.href}" target="_blank" rel="noopener">
      <span>${escapeHtml(d[state.lang])}</span>
      <code>${escapeHtml(d.file)}</code>
    </a>`
  ).join('');
}

/* ---------- Releases Timeline ---------- */
function renderReleases() {
  const wrap = document.getElementById('releaseTimeline');
  if (!wrap) return;

  const list = RELEASES.filter(
    (r) => state.releaseFilter === 'all' || r.categories.includes(state.releaseFilter)
  );

  wrap.innerHTML = list
    .map(
      (r) => `<article class="release-card${r.latest ? ' is-latest' : ''}">
        <div class="release-top">
          <div class="release-ver-group">
            <span class="release-ver">v${escapeHtml(r.version)}</span>
            <span class="release-build">${escapeHtml(r.build)}</span>
            <span class="release-plugin-note">${escapeHtml(r.pluginNote[state.lang])}</span>
          </div>
          <a class="text-link" href="https://github.com/Ne1ther/EquationLab/releases/tag/${encodeURIComponent(r.tag)}" target="_blank" rel="noopener">${escapeHtml(t('releases.openTag'))} →</a>
        </div>
        <h3 class="release-headline">${escapeHtml(r.headline[state.lang])}</h3>
        <ul class="release-list">
          ${r.highlights[state.lang].map((h) => `<li>${escapeHtml(h)}</li>`).join('')}
        </ul>
      </article>`
    )
    .join('');

  document.querySelectorAll('[data-rel-filter]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.relFilter === state.releaseFilter);
  });
}

/* ---------- Lightbox ---------- */
function openLightbox(src, alt) {
  const box = document.getElementById('lightbox');
  const img = document.getElementById('lightboxImg');
  if (!box || !img) return;
  img.src = src;
  img.alt = alt || '';
  box.hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeLightbox() {
  const box = document.getElementById('lightbox');
  if (!box || box.hidden) return;
  box.hidden = true;
  document.body.style.overflow = '';
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/* ---------- Scrollspy ---------- */
function initScrollSpy() {
  const navLinks = Array.from(document.querySelectorAll('.main-nav a[href^="#"]'));
  const sections = navLinks
    .map((a) => document.querySelector(a.getAttribute('href')))
    .filter(Boolean);
  if (!('IntersectionObserver' in window) || !sections.length) return;

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const id = `#${entry.target.id}`;
        navLinks.forEach((a) => a.classList.toggle('is-current', a.getAttribute('href') === id));
      });
    },
    { rootMargin: '-25% 0px -65% 0px' }
  );
  sections.forEach((s) => observer.observe(s));
}

/* ---------- Wire Events ---------- */
function bindEvents() {
  // Language & Theme
  document.getElementById('langToggle')?.addEventListener('click', () => {
    applyLang(state.lang === 'zh' ? 'en' : 'zh');
  });

  document.getElementById('themeToggle')?.addEventListener('click', () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  });

  // Mobile Menu
  const menuBtn = document.getElementById('menuToggle');
  const mobileNav = document.getElementById('mobileNav');
  menuBtn?.addEventListener('click', () => {
    const nextOpen = mobileNav.hidden;
    mobileNav.hidden = !nextOpen;
    menuBtn.setAttribute('aria-expanded', String(nextOpen));
  });
  mobileNav?.addEventListener('click', (e) => {
    if (e.target.closest('a')) {
      mobileNav.hidden = true;
      menuBtn?.setAttribute('aria-expanded', 'false');
    }
  });

  // Hero tabs
  document.querySelectorAll('[data-hero-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.heroTab = btn.dataset.heroTab;
      state.heroTabUserLocked = true;
      renderHeroShowcase();
    });
  });

  document.getElementById('heroZoomTrigger')?.addEventListener('click', () => {
    const img = document.getElementById('heroImage');
    if (img) openLightbox(img.src, img.alt);
  });

  // Comparison mode & right target
  document.querySelectorAll('[data-compare-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.compareMode = btn.dataset.compareMode;
      renderComparisonState();
    });
  });
  document.querySelectorAll('[data-compare-right]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.compareRight = btn.dataset.compareRight;
      renderComparisonState();
    });
  });

  // Lightbox triggers
  document.querySelectorAll('[data-zoom-src]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const img = btn.querySelector('img');
      openLightbox(btn.dataset.zoomSrc, img?.alt || '');
    });
  });
  document.getElementById('lightboxClose')?.addEventListener('click', closeLightbox);
  document.getElementById('lightbox')?.addEventListener('click', (e) => {
    if (e.target.id === 'lightbox') closeLightbox();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeLightbox();
  });

  // Playground presets & dynamic controls
  document.getElementById('presetPills')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-preset-id]');
    if (!btn) return;
    state.presetId = btn.dataset.presetId;
    document.querySelectorAll('#presetPills [data-preset-id]').forEach((el) => {
      const active = el.dataset.presetId === state.presetId;
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-selected', String(active));
    });
    renderPlayground();
  });

  document.getElementById('formulaSizeSelect')?.addEventListener('change', (e) => {
    const val = Number.parseFloat(e.target.value);
    state.formulaScale = Number.isFinite(val) ? val / 1.38 : 1;
    renderPlayground();
  });

  document.getElementById('dynamicControls')?.addEventListener('click', (e) => {
    if (e.target.closest('#toggleColorChip')) {
      state.highlightDisc = !state.highlightDisc;
      renderPlayground();
      return;
    }
    if (e.target.closest('#toggleLimitsChip')) {
      state.limitsAbove = !state.limitsAbove;
      renderPlayground();
      return;
    }
    const nfBtn = e.target.closest('[data-numfmt]');
    if (nfBtn) {
      state.numFmtId = nfBtn.dataset.numfmt;
      renderPlayground();
    }
  });

  document.getElementById('copyLatexBtn')?.addEventListener('click', (e) => {
    const text = document.getElementById('latexOutput')?.textContent || '';
    copyText(text, e.currentTarget);
  });
  document.getElementById('copyCliBtn')?.addEventListener('click', (e) => {
    const text = document.getElementById('cliOutput')?.textContent || '';
    copyText(text, e.currentTarget);
  });

  // Shortcuts filter & search
  document.getElementById('shortcutFilters')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sc-filter]');
    if (!btn) return;
    state.shortcutFilter = btn.dataset.scFilter;
    renderShortcuts();
  });
  document.getElementById('shortcutSearch')?.addEventListener('input', (e) => {
    state.shortcutQuery = e.target.value;
    renderShortcuts();
  });

  // CLI tabs & copy
  document.querySelectorAll('[data-cli-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.cliTab = btn.dataset.cliTab;
      renderCliSnippet();
    });
  });
  document.getElementById('copySnippetBtn')?.addEventListener('click', (e) => {
    const text = document.getElementById('cliSnippetCode')?.textContent || '';
    copyText(text, e.currentTarget);
  });
  document.getElementById('copyPromptBtn')?.addEventListener('click', (e) => {
    const text = document.getElementById('aiPromptText')?.textContent || '';
    copyText(text, e.currentTarget);
  });
  document.getElementById('copyDevBuildBtn')?.addEventListener('click', (e) => {
    const text = document.getElementById('devBuildCode')?.textContent || '';
    copyText(text, e.currentTarget);
  });

  // Wizard
  document.getElementById('wizardSymptoms')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-wizard-id]');
    if (!btn) return;
    state.wizardId = btn.dataset.wizardId;
    renderWizard();
  });

  // Releases filter
  document.getElementById('releaseFilters')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-rel-filter]');
    if (!btn) return;
    state.releaseFilter = btn.dataset.relFilter;
    renderReleases();
  });
}

/* ---------- Boot ---------- */
initCompareSlider();
bindEvents();
applyLang(state.lang);
initScrollSpy();
