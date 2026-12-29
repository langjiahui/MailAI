/* Reading security. The badge opens a short summary, explicit evidence links
 * open the inspector. Keep one surface and one source of truth per message. */
let securityAnalysisEmail = null;

function securityIcon(kind) {
  const paths = {
    sender:'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 7 0 0 1 16 0Z',
    clip:'M20 11 11 20a6 6 0 0 1-8-9l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l8-8',
    arrow:'M4 12h16m-6-6 6 6-6 6',
    next:'m9 6 6 6-6 6',
  };
  const mark = kind === 'success' ? 'M8 12l3 3 5-6' : kind === 'muted' ? 'M9 12h6' : 'M12 7.5V13m0 3v.2';
  const path = paths[kind] || `M12 2 3.5 5.5V11c0 5 4 9 8.5 11 4.5-2 8.5-6 8.5-11V5.5Z ${mark}`;
  return `<svg class="security-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
}

function securityHeading(risk) {
  if (risk.reviewed || risk.class === 'muted') return risk.text;
  return readingActionText('evidence.' + ({success:'clean', warn:'review', danger:'danger'})[risk.class]);
}

function securityRow(label, value) {
  return `<div class="security-row"><span class="info-label">${esc(label)}</span><span>${esc(value)}</span></div>`;
}

function securityScore(email, risk) {
  if (risk.class === 'muted' || email.score == null) return '';
  return securityRow(readingActionText(risk.reviewed ? 'evidence.original' : 'evidence.score'), `${Number(email.score)} / 100`);
}

function securityFileSummary(mail) {
  const files = mail.attachment_analysis.filter(Boolean);
  const count = Math.max(mail.attachments.length, files.length);
  if (!count) return '';
  // A missing result, or a scan of only some files, is not a negative result.
  if (files.some(file => file.has_macro)) return readingActionText('evidence.macro');
  if (files.some(file => file.findings?.length)) return readingActionText('evidence.fileRisk');
  if (count === files.length && files.every(file => file.has_macro === false)) return readingActionText('evidence.noMacro');
  return readingActionText(count === 1 ? 'evidence.oneFile' : 'evidence.files').replace('{n}', count);
}

function renderSecuritySummary(email) {
  const risk = getRiskLabel(email.score, email.verdict, email);
  const count = Number(email.sender_profile?.message_count);
  const history = count > 0 ? readingActionText(count === 1 ? 'evidence.historyOne' : 'evidence.history').replace('{n}', count)
    : email.from_addr || readingActionText('evidence.noHistory');
  const files = securityFileSummary(email);
  return `<div class="security-flyout-result security-${risk.class}">
      <h4>${securityIcon(risk.class)}${esc(securityHeading(risk))}</h4>
      ${securityRow(readingActionText('evidence.sender'), history)}
      ${files ? securityRow(readingActionText('evidence.attachment'), files) : ''}
      ${securityScore(email, risk)}
    </div>
    <button type="button" class="security-details-link" onclick="toggleSecurityAnalysis(true)">
      ${readingActionText('evidence.details')}${securityIcon('arrow')}
    </button>`;
}

function renderSecurityAnalysis(e) {
  const risk = getRiskLabel(e.score, e.verdict, e);
  const riskScore = Number(e.score || 0);
  const score = securityScore(e, risk);
  const busy = mailAnalysisBusy.has(mailAnalysisKey(e.id, selectedEmailAccountId || activeMailAccount()?.id || ''));
  const riskSummary = risk.class === 'danger'
    ? mailaiText('检测到高风险信号，请勿直接点击链接或打开可疑附件。')
    : risk.class === 'warn'
      ? mailaiText('发现需要核实的信号，建议确认发件人和邮件意图。')
      : risk.class === 'muted'
        ? mailaiText('这封邮件尚未完成智能安全分析。')
        : risk.reviewed
          ? mailaiText('已结合人工反馈确认，可继续阅读邮件内容。')
          : mailaiText('暂未发现明显安全风险，可正常阅读并保持必要警惕。');
  const llmReasons = (e.llm_reasons || []).length ? `
    <div class="reading-section">
      <div class="section-title"><span>${readingActionText('evidence.model')}</span></div>
      <ul class="findings">${e.llm_reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>
    </div>
  ` : '';

  const evidenceSummary = e.evidence_summary || {};
  const evidenceDimensions = (evidenceSummary.dimensions || []).length ? `
    <div class="reading-section insight-section evidence-fusion">
      <div class="section-title"><span><span data-i18n="ui.f8104b5fb981">风险线索概览</span></span><small><span data-i18n="ui.b4deab873f4f">${evidenceSummary.dimension_count} 类线索 · ${evidenceSummary.signal_count} 项发现</span></small></div>
      <div class="evidence-dimensions">
        ${evidenceSummary.dimensions.map(d => `
          <div class="evidence-dimension" title="${esc((d.evidence || []).map(mailaiSystemMessage).join(currentI18nLanguage() === 'en' ? '; ' : '；'))}">
            <span>${esc(ruleCategoryLabel(mailaiSystemMessage(d.name)))}</span><b>+${Number(d.weight || 0)}</b><small><span data-i18n="ui.339e6aa5b9f1">${d.count} 项</span></small>
          </div>`).join('')}
      </div>
    </div>` : '';

  return `
      <div class="security-flyout-head">
        <h3>${readingActionText('evidence.title')}</h3>
        <button type="button" aria-label="关闭智能研判明细" onclick="toggleSecurityAnalysis(false)" data-i18n-aria="ui.b98557168a2a" data-dialog-close><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg></button>
      </div>
      <div class="security-analysis-grid" tabindex="0">
        <div class="security-flyout-result security-${risk.class}">
          <h4>${securityIcon(risk.class)}${esc(securityHeading(risk))}</h4>
          <p>${esc(riskSummary)}</p>
          ${score}
        </div>
        ${e.verdict === 'unreviewed' ? `<div class="reading-section"><button type="button" class="btn-primary" data-mail-analyze ${busy ? 'disabled' : ''}>${esc(readingActionText(busy ? 'read.analysisRunning' : 'read.analyze'))}</button><p>${esc(readingActionText('read.analysisScope'))}</p></div>` : ''}
        ${evidenceDimensions}
        ${risk.class !== 'muted' && (e.findings || []).length ? `<div class="reading-section insight-section">
          <div class="section-title"><span>${mailaiT('read.findings') || '具体发现'}</span><small>${(mailaiT('read.findingsScore') || '累计风险分 {n}').replace('{n}', riskScore)}</small></div>
          <ul class="findings">${renderFindings(e.findings)}</ul>
        </div>` : ''}
        ${llmReasons}
        ${renderSenderProfile(e.sender_profile, e.from_addr)}
        ${renderCampaignInsight(e.campaign)}
        ${renderThreadContext(e.thread_context)}
        ${renderUrlChains(e.url_chain)}
        ${renderAttachmentAnalysis(e.attachment_analysis)}
      </div>
  `;
}

function securityDisclosure(title, body) {
  return `<details class="security-technical"><summary>${securityIcon('next')}${esc(title)}</summary>
    <div class="info-grid">${body}</div></details>`;
}

function renderSenderProfile(profile, fallback) {
  const address = profile?.sender_key || fallback;
  if (!address) return '';
  function values(value) {
    if (typeof value === 'string') {
      try { value = JSON.parse(value); } catch { return []; }
    }
    return Array.isArray(value) ? value : [];
  }
  const features = profile ? [
    securityRow(readingActionText('evidence.senderScore'), profile.risk_score ?? '—'),
    securityRow(readingActionText('ui.00ac6ab3be8f'), values(profile.common_hours).join(', ') || '—'),
    securityRow(readingActionText('ui.feb5472bc2bd'), values(profile.typical_categories).map(mailCategoryLabel).join(', ') || '—'),
    securityRow(readingActionText('ui.dfe5931e2554'), values(profile.attachment_types).join(', ') || '—'),
  ].join('') : '';
  return `<div class="reading-section">
    <div class="section-title">${securityIcon('sender')}<span>${readingActionText('evidence.profile')}</span></div>
    <div class="info-grid">
      ${securityRow(readingActionText('ui.73075237fd0f'), address)}
      ${profile?.message_count != null ? `<div class="security-row"><span class="info-label" data-i18n="ui.16b33414b941">历史邮件</span><span data-i18n="ui.0f9682f4fe65">${Number(profile.message_count)} 封</span></div>` : ''}
      ${profile?.first_seen ? securityRow(readingActionText('ui.f28362666fee'), fmtDate(profile.first_seen)) : ''}
    </div>
    ${features ? securityDisclosure(readingActionText('evidence.moreSender'), features) : ''}
  </div>`;
}

function renderUrlChains(chains) {
  // 防御性处理：后端可能返回 null / 字符串 / 对象
  if (typeof chains === 'string') {
    try { chains = JSON.parse(chains); } catch { chains = null; }
  }
  if (!Array.isArray(chains) || !chains.length) return '';

  // 节点流程图：短链 → 中间跳 最终落地。只有连接失败/阻断才标红；
  // 过去只要存在最终域名就标红，会把正常解析出的 IP 错画成风险 IP。
  const host = u => { try { return new URL(u).hostname; } catch { return u || '-'; } };
  return `
    <div class="reading-section">
      <div class="section-title"><span>${readingActionText('evidence.chain')}</span></div>
      ${chains.map(c => {
        const steps = (c.chain || []);
        const trusted = c.trusted_final === true;
        const failed = c.status === 'error' || c.status === 'timeout' || steps.some(step => step.status === 0 || step.status >= 400);
        const nodes = steps.map((s, i) => {
          const isLast = i === steps.length - 1;
          const bad = s.status >= 400 || s.status === 0;
          const cls = bad ? 'danger' : (isLast && trusted ? 'trusted' : (i === 0 ? 'start' : 'mid'));
          return `
            <div class="chain-node ${cls}">
              <div class="chain-node-dot"></div>
              <div class="chain-node-info">
                <div class="chain-node-host">${esc(host(s.url))}</div>
                <div class="chain-node-url" title="${esc(s.url)}">${esc(s.url)}</div>
                <div class="chain-node-status ${s.status >= 400 || s.status === 0 ? 'bad' : ''}">${s.status || mailaiText('连接失败')}</div>
              </div>
            </div>
            ${!isLast ? '<div class="chain-link"></div>' : ''}
          `;
        }).join('');
        return `
        <div class="chain-box">
          <div class="chain-final ${trusted ? 'trusted' : (failed ? 'danger' : '')}">
            ${desktopIcon(trusted ? 'complete' : failed ? 'warning' : 'forward')} ${trusted ? mailaiText('可信域名') : (failed ? mailaiText('链路异常') : mailaiText('最终落地'))}：${esc(c.final_domain || '-')}${c.final_ip ? mailaiTemplate`（解析 IP: ${esc(c.final_ip)}）` : ''}
            ${steps.length > 1 ? `<span class="chain-hops"><span data-i18n="ui.a9754731401a">共 ${steps.length} 次跳转</span></span>` : ''}
          </div>
          <div class="chain-flow">${nodes}</div>
        </div>`;
      }).join('')}
    </div>
  `;
}

function renderAttachmentAnalysis(list) {
  const files = list.filter(Boolean);
  if (!files.length) return '';
  return `<div class="reading-section">
    <div class="section-title">${securityIcon('clip')}<span>${readingActionText('evidence.checked')}</span></div>
    ${files.map(file => {
      const macro = file.has_macro ? 'macro' : file.has_macro === false ? 'noMacro' : 'unknown';
      const technical = [
        file.sha256 && securityRow('SHA256', file.sha256),
        file.real_type && securityRow(readingActionText('ui.8ea6f22a9201'), file.real_type),
        Array.isArray(file.archive_contents) && file.archive_contents.length && securityRow(readingActionText('ui.fa5398fd7e94'), file.archive_contents.join(', ')),
      ].filter(Boolean).join('');
      return `<div class="att-analysis">
        <div class="att-analysis-name">${esc(file.name)}</div>
        <div class="security-file-summary">${esc(attachmentTypeLabel('', String(file.name || '')))} · ${readingActionText('evidence.' + macro)}</div>
        ${file.findings?.length ? `<ul class="findings">${renderFindings(file.findings)}</ul>` : ''}
        ${technical ? securityDisclosure(readingActionText('evidence.technical'), technical) : ''}
      </div>`;
    }).join('')}
  </div>`;
}

const mailSecurity = (() => {
  let panel, trigger, opener, reader, listeners, observer, animation;
  const summary = () => panel.dataset.view === 'summary';
  const gap = 10;

  function position() {
    if (!panel || panel.inert) return;
    const zoom = parseFloat(getComputedStyle(document.body).zoom) || 1;
    const width = innerWidth / zoom, height = innerHeight / zoom;
    const reading = reader.getBoundingClientRect();
    if (!reading.width || !trigger.isConnected) return close(false, true);
    if (summary()) {
      const box = trigger.getBoundingClientRect();
      if (!box.width) return close(false, true);
      // A keyboard/command activation can target a scrolled-out header. Anchor
      // to the visible edge without disturbing the reader's scroll position.
      const below = height - Math.max(box.bottom, reading.top) / zoom - gap;
      const above = Math.min(box.top / zoom, height) - gap;
      const up = below < 245 && above > below;
      const space = up ? above : below;
      const w = Math.min(320, width - 2 * gap);
      const left = Math.max(gap, Math.min(width - gap - w, box.right / zoom - w));
      const edge = Math.max(gap, up ? height - above : height - below);
      Object.assign(panel.style, {
        width:w + 'px', left:left + 'px',
        top:up ? 'auto' : edge + 'px', bottom:up ? edge + 'px' : 'auto',
        maxHeight:Math.max(0, space - gap) + 'px',
        transformOrigin:up ? 'right bottom' : 'right top',
      });
      return;
    }
    // Reuse the occupied dock without unmounting the conversation. For a
    // standalone inspector, take space only from a sufficiently wide reader.
    const dock = document.body.matches('.assistant-docked,.assistant-split');
    const available = width - reading.left / zoom - 440;
    const reserve = !dock && innerWidth > 1024 && available >= 334;
    const target = Math.max(334, Math.min(412, width * .26));
    const w = dock ? width - reading.right / zoom : Math.min(target, reserve ? available : width);
    const top = Math.max(0, reading.top / zoom);
    panel.dataset.placement = dock ? 'shared' : reserve ? 'inline' : 'overlay';
    Object.assign(panel.style, {top:top + 'px', width:w + 'px', height:Math.max(0, height - top) + 'px'});
    if (reserve) reader.style.marginRight = w + 'px';
    else reader.style.removeProperty('margin-right');
    const assistant = document.getElementById('mail-assistant');
    if (assistant.inert !== dock) assistant.inert = dock;
  }

  function render() {
    panel.innerHTML = summary() ? renderSecuritySummary(securityAnalysisEmail) : renderSecurityAnalysis(securityAnalysisEmail);
    applyI18n(panel);
  }

  // Only language changes need a live scroll/focus snapshot. Do not force
  // the reader to lay out between reserving its column and painting the UI.
  function refresh() {
    if (!panel || panel.inert) return;
    const grid = panel.querySelector('.security-analysis-grid');
    const top = (grid || panel).scrollTop;
    const focusable = 'button,a,summary,[tabindex]';
    const focus = [...panel.querySelectorAll(focusable)].indexOf(document.activeElement);
    const expanded = [...panel.querySelectorAll('details')].map(d => d.open);
    render();
    panel.querySelectorAll('details').forEach((d,i) => { if (expanded[i]) d.open = true; });
    if (focus >= 0) panel.querySelectorAll(focusable)[focus]?.focus({preventScroll:true});
    (panel.querySelector('.security-analysis-grid') || panel).scrollTop = top;
    position();
  }

  function animate(opening) {
    animation?.cancel();
    animation = null;
    if (!panel.animate || matchMedia('(prefers-reduced-motion: reduce)').matches ||
        document.documentElement.hasAttribute('data-ui-motion-paused')) return;
    const rest = {opacity:1, transform:'none'};
    const offset = {opacity:0, transform:summary() ? 'translateY(-3px) scale(.985)' : 'translateX(12px)'};
    animation = panel.animate(opening ? [offset,rest] : [rest,offset], {
      duration:opening ? (summary() ? 140 : 190) : 120, easing:'cubic-bezier(.2,.75,.25,1)',
    });
  }

  function release(replacingSummary = false) {
    listeners?.abort();
    observer?.disconnect();
    animation?.cancel();
    listeners = observer = animation = null;
    if (!panel || replacingSummary) return;
    panel.inert = true;
    panel.classList.add('hidden');
    if (!summary()) {
      reader.style.removeProperty('margin-right');
      document.body.classList.remove('security-flyout-open');
      document.getElementById('mail-assistant').inert = false;
    }
    panel = trigger = reader = opener = null;
  }

  function close(restore = true, immediate = false) {
    if (!panel || panel.inert) return;
    listeners.abort();
    observer.disconnect();
    trigger.setAttribute('aria-expanded','false');
    panel.inert = true;
    if (restore && opener?.isConnected) opener.focus({preventScroll:true});
    if (immediate) return release();
    animate(false);
    if (!animation) return release();
    const outgoing = animation;
    outgoing.finished.then(() => { if (animation === outgoing) release(); }, () => {});
  }

  function outside(event) {
    if (panel.contains(event.target) || trigger.contains(event.target) || event.target.closest('dialog[open]')) return;
    if (summary() || panel.dataset.placement === 'overlay' || !reader.contains(event.target)) close(false);
  }

  function show(view) {
    const node = document.getElementById('security-analysis-panel');
    const badge = document.querySelector('.security-result-trigger');
    if (!node || !badge || !securityAnalysisEmail) return;
    if (panel && !panel.inert && panel.dataset.view === view) return;
    const origin = document.activeElement?.closest('.phishing-alert-banner') || opener || badge;
    // Switch the live popover in place. Hiding and immediately unhiding the
    // same node invalidates document-wide visibility selectors in WebKit.
    release(panel && summary() && view === 'detail');
    panel = node;
    trigger = badge;
    reader = document.getElementById('reading-pane');
    opener = origin;
    panel.dataset.view = view;
    panel.removeAttribute('style');
    panel.removeAttribute('data-placement');
    panel.setAttribute('role', summary() ? 'dialog' : 'complementary');
    if (panel.inert) panel.inert = false;
    position();
    if (!panel) return;
    render();
    if (trigger.getAttribute('aria-expanded') !== 'true') trigger.setAttribute('aria-expanded','true');
    if (!summary()) document.body.classList.add('security-flyout-open');
    if (panel.classList.contains('hidden')) panel.classList.remove('hidden');
    animate(true);
    (summary() ? panel.querySelector('button') : panel).focus({preventScroll:true});

    listeners = new AbortController();
    const options = {capture:true, signal:listeners.signal};
    document.addEventListener('pointerdown',outside,options);
    document.addEventListener('keydown',event => {
      if (event.key !== 'Escape' || event.isComposing || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    },options);
    if (summary()) {
      document.addEventListener('focusin',outside,options);
      reader.addEventListener('scroll',() => close(false),options);
      window.addEventListener('blur',() => close(false),{signal:listeners.signal});
    }
    window.addEventListener('resize',position,options);
    observer = new ResizeObserver(position);
    observer.observe(reader);
    observer.observe(trigger);
  }
  return {
    toggle(force) {
      if (force === false || (force == null && panel && !panel.inert)) close();
      else show(force ? 'detail' : 'summary');
    },
    refresh,
    clear() {
      release();
      securityAnalysisEmail = null;
      document.getElementById('security-analysis-panel')?.remove();
    },
  };
})();

function toggleSecurityAnalysis(forceOpen = null) { mailSecurity.toggle(forceOpen); }
function refreshSecurityAnalysisLanguage() { mailSecurity.refresh(); }
function removeSecurityFlyout() { mailSecurity.clear(); }

// Only actions on the selected incoming message use its verdict. Previews,
// compose, contacts, and unrelated links must not inherit a stale warning.
function needsReadingConfirmation(source, attachment) {
  const mail = securityAnalysisEmail;
  if (!mail || getRiskLabel(mail.score, mail.verdict, mail).class !== 'danger') return false;
  if (source.closest('#reading-content')) return true;
  return attachment?.source === 'email' && source.closest('.file-preview') &&
    isSelectedAnalysisMail(attachment.id, attachment.accountId);
}

async function confirmReadingAction(kind, target, source) {
  const mail = securityAnalysisEmail;
  const original = source.href;
  const confirmed = await mailaiAsk({
    title:readingActionText('evidence.' + kind),
    message:readingActionText('evidence.caution'),
    securityTarget:target,
    danger:true,
    confirmText:readingActionText(kind === 'saveFile' ? 'evidence.save' : 'evidence.proceed'),
  });
  return confirmed && source.isConnected && source.href === original && mail === securityAnalysisEmail;
}

async function openReadingLink(url, source) {
  if (!url.startsWith('mailto:') && needsReadingConfirmation(source) &&
      !await confirmReadingAction('openLink', new URL(url).host, source)) return;
  return openSafeMailLink(url);
}
