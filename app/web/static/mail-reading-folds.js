/* Display the complete message in source order, including signatures and quotes. */
(() => {
  window.mailaiReadingText = (email) => mdToHtml(email?.body_text || '');
})();

/* Presentation-only compatibility for Windows-authored HTML signatures. */
window.mailaiPrepareReadingMarkup = doc => {
  const view = doc.defaultView;
  for (const node of doc.body.querySelectorAll('span,font')) {
    // Only Wingdings' documented phone/envelope slots. Other symbol fonts and
    // unknown glyphs must retain their original meaning and content.
    const family = view.getComputedStyle(node).fontFamily.split(',')[0].replace(/["']/g,'').trim();
    if (!/^Wingdings$/i.test(family)) continue;
    for (const text of [...node.childNodes].filter(child=>child.nodeType===3)) {
      const converted = text.nodeValue.replace(/[\u0028\u0029\u002a\uF028\uF029\uF02A]/g, glyph => {
        const slot=glyph.charCodeAt(0)&255;
        return slot===42 ? '✉' : '☎';
      });
      if (converted===text.nodeValue) continue;
      // Split runs so unknown characters still use the sender's original font.
      const fragment=doc.createDocumentFragment();
      for (const glyph of text.nodeValue) {
        if (/[\u0028\u0029\u002a\uF028\uF029\uF02A]/.test(glyph)) {
          const icon=doc.createElement('span');
          icon.style.setProperty('font-family','Arial, sans-serif','important');
          icon.textContent=(glyph.charCodeAt(0)&255)===42?'✉':'☎';
          fragment.append(icon);
        } else fragment.append(doc.createTextNode(glyph));
      }
      text.replaceWith(fragment);
    }
  }
  // Word-pasted signatures can carry tiny image tags whose file:/CID source
  // was unavailable and stripped. Hide only empty decorative slots, not real
  // images, remote-image placeholders, or meaningful alternative text.
  for (const image of doc.querySelectorAll('img:not([src]):not([srcset])')) {
    const width=Number(image.getAttribute('width')), height=Number(image.getAttribute('height'));
    if (width>0 && height>0 && width<=24 && height<=24 && !(image.getAttribute('alt')||'').trim()) {
      image.style.setProperty('display','none','important');
    }
  }
  // Recognize a complete, dedicated forward-header box by its direct rows.
  // Never move subsequent siblings (the actual message body) into the fold.
  const labels=/^(?:发件人|发送时间|收件人|抄送|主题|From|Sent|Date|To|Cc|Subject)\s*[:：]/i;
  const headers=[...doc.querySelectorAll('[id="divRplyFwdMsg"]')];
  for (const box of doc.querySelectorAll('blockquote div')) {
    const rows=[...box.children];
    if (rows.length<3 || rows.length>7 || rows.some(row=>row.tagName!=='DIV' || !labels.test(row.textContent.trim()))) continue;
    if ([...box.childNodes].some(node=>node.nodeType===3 && node.nodeValue.trim())) continue;
    const text=box.textContent;
    if (/(?:发件人|From)\s*[:：]/i.test(text) && /(?:收件人|To)\s*[:：]/i.test(text) && /(?:主题|Subject)\s*[:：]/i.test(text)) headers.push(box);
  }
  const resolveKnownName = raw => {
    const val = String(raw || '').trim();
    if (!val || !val.includes('@')) return val;
    const addr = val.toLowerCase();
    const matchFromList = list => {
      for (const item of list || []) {
        if (String(item?.from_addr || item?.email || '').trim().toLowerCase() === addr) {
          const n = String(item?.from_name || item?.name || '').trim();
          if (n && !n.includes('@')) return n;
        }
      }
      return '';
    };
    if (typeof selectedEmailDetail === 'object' && selectedEmailDetail) {
      const hit = matchFromList([selectedEmailDetail]);
      if (hit) return hit;
    }
    if (typeof allEmails !== 'undefined' && Array.isArray(allEmails)) {
      const hit = matchFromList(allEmails);
      if (hit) return hit;
    }
    return val;
  };
  const isEnglish = typeof currentI18nLanguage === 'function' && currentI18nLanguage() === 'en';
  const rt = (key, fallback = '') => mailaiT(key) || (typeof MAILAI_UI_COPY === 'object' ? MAILAI_UI_COPY[key]?.[isEnglish ? 1 : 0] : '') || fallback;
  const formatConciseDate = raw => {
    let val = String(raw || '').trim()
      .replace(/[（(]\s*(?:星期[一二三四五六日天]|周[一二三四五六日天]|Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*\s*[）)]/gi, '')
      .replace(/(?:星期[一二三四五六日天]|周[一二三四五六日天])\s*/g, '')
      .replace(/(\d{1,2}:\d{2}):\d{2}/, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    const curYear = new Date().getFullYear();
    const iso = val.match(/^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(?:\s+(\d{1,2}:\d{2}))?/);
    if (iso) {
      const [, y, m, d, hm] = iso;
      if (isEnglish) {
        const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        const mon = months[Number(m) - 1];
        if (mon) {
          const base = Number(y) === curYear ? `${mon} ${Number(d)}` : `${mon} ${Number(d)}, ${y}`;
          return hm ? `${base} ${hm}` : base;
        }
      } else {
        const base = Number(y) === curYear
          ? rt('read.historyDateMd', `${Number(m)}/${Number(d)}`).replace('{0}', String(Number(m))).replace('{1}', String(Number(d)))
          : rt('read.historyDateYmd', `${y}-${Number(m)}-${Number(d)}`).replace('{0}', y).replace('{1}', String(Number(m))).replace('{2}', String(Number(d)));
        return hm ? `${base} ${hm}` : base;
      }
    }
    return val.slice(0, 24);
  };
  const extractHeaderMeta = header => {
    const rawLines = [];
    const collect = node => {
      if (node.nodeType === 3) {
        rawLines.push(node.nodeValue || '');
        return;
      }
      if (node.nodeType !== 1) return;
      if (node.tagName === 'BR') { rawLines.push('\n'); return; }
      const block = /^(?:DIV|P|TR|LI)$/.test(node.tagName);
      if (block) rawLines.push('\n');
      for (const child of node.childNodes) collect(child);
      if (block) rawLines.push('\n');
    };
    collect(header);
    const lines = rawLines.join('').split(/\r?\n/).map(s => s.replace(/\u00a0/g, ' ').trim()).filter(Boolean);
    let sender = '', date = '', subject = '';
    for (const line of lines) {
      if (!sender) {
        const m = line.match(/^(?:发件人|From)\s*[:：]\s*(.+)$/i);
        if (m) {
          let val = m[1].trim().replace(/\[mailto:[^\]]*\]/gi, '').trim();
          const named = val.match(/^["'“”]?([^<"'(（\[]+?)["'“”]?\s*(?:<[^>]+>|\([^)]*@[^)]*\)|（[^）]*@[^）]*）)/);
          if (named && named[1].trim()) val = named[1].trim();
          val = val.replace(/^["'<]+|["'>]+$/g, '').trim();
          val = resolveKnownName(val);
          if (val) sender = val.slice(0, 28);
        }
      }
      if (!date) {
        const m = line.match(/^(?:发送时间|时间|日期|Sent|Date)\s*[:：]\s*(.+)$/i);
        if (m) date = formatConciseDate(m[1]);
      }
      if (!subject) {
        const m = line.match(/^(?:主题|Subject)\s*[:：]\s*(.+)$/i);
        if (m) {
          const cleanSub = m[1].trim().replace(/^(?:(?:re|fw|fwd|回复|转发)\s*[:：]\s*)+/i, '').trim();
          if (cleanSub) subject = cleanSub.slice(0, 48);
        }
      }
    }
    return {sender, date, subject};
  };
  for (const header of headers) {
    if (header.closest('[data-mailai-history-header]')) continue;
    const text=header.textContent || '';
    if (!/(?:From|发件人)\s*[:：]/i.test(text) || !/(?:Subject|主题)\s*[:：]/i.test(text)) continue;
    const meta = extractHeaderMeta(header);
    const details=doc.createElement('details');
    details.setAttribute('data-mailai-history-header','');
    if (meta.sender) details.dataset.mailaiSender = meta.sender;
    if (meta.date) details.dataset.mailaiDate = meta.date;
    if (meta.subject) details.dataset.mailaiSubject = meta.subject;
    const summary=doc.createElement('summary');
    const info=doc.createElement('span');
    info.className='mailai-hist-meta';
    if (meta.sender || meta.date || meta.subject) {
      if (meta.sender) {
        const nameEl=doc.createElement('b');
        nameEl.textContent=meta.sender;
        info.append(nameEl);
      }
      if (meta.date) {
        const timeEl=doc.createElement('time');
        timeEl.textContent=meta.date;
        info.append(timeEl);
      }
      if (meta.subject) {
        const subEl=doc.createElement('em');
        subEl.className='mailai-hist-subject';
        subEl.textContent=meta.subject;
        info.append(subEl);
      }
    } else {
      const fallback=doc.createElement('b');
      fallback.textContent=mailaiT('read.historyHeader') || (isEnglish ? 'Previous message details' : '历史邮件信息');
      info.append(fallback);
    }
    const toggle=doc.createElement('span');
    toggle.className='mailai-hist-more';
    toggle.textContent=rt('read.historyDetails', 'Details');
    summary.append(info, toggle);
    header.before(details); details.append(summary,header);
  }
  // Since historical quotes live inside a clean editorial fold, strip redundant
  // client-authored horizontal divider bars and leading blank spacers so
  // content sits flush below the header instead of dropping down.
  const stripDividerNode = node => {
    if (!node || node.nodeType !== 1) return false;
    if (node.tagName === 'HR') {
      node.style.setProperty('display', 'none', 'important');
      return true;
    }
    const style = view.getComputedStyle(node);
    const empty = !node.textContent.replace(/\u00a0/g, '').trim();
    if (empty && node.querySelector?.('hr')) {
      node.querySelectorAll('hr').forEach(hr => hr.style.setProperty('display', 'none', 'important'));
      return true;
    }
    if (empty && (
      (style.borderTopStyle !== 'none' && parseFloat(style.borderTopWidth) > 0) ||
      (style.borderBottomStyle !== 'none' && parseFloat(style.borderBottomWidth) > 0) ||
      (node.getBoundingClientRect && node.getBoundingClientRect().height > 0 && node.getBoundingClientRect().height <= 4 &&
       style.backgroundColor && style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.backgroundColor !== 'transparent')
    )) {
      node.style.setProperty('display', 'none', 'important');
      return true;
    }
    let stripped = false;
    if (style.borderTopStyle !== 'none' && parseFloat(style.borderTopWidth) > 0) {
      node.style.setProperty('border-top', '0', 'important');
      node.style.setProperty('padding-top', '0', 'important');
      stripped = true;
    }
    return stripped;
  };
  const isEmptySpacer = node => {
    if (!node || node.nodeType !== 1) return false;
    if (node.tagName === 'BR') return true;
    if (!/^(?:DIV|P|SPAN)$/.test(node.tagName)) return false;
    if (node.querySelector?.('img,table,details,blockquote,input,iframe,svg')) return false;
    return !node.textContent.replace(/\u00a0/g, '').trim();
  };
  const trimLeadingGaps = (root, depth = 0) => {
    if (!root || depth > 4) return;
    let guard = 0;
    for (let child = root.firstChild; child && guard < 20; guard += 1) {
      const next = child.nextSibling;
      if (child.nodeType === 3) {
        if (!child.nodeValue.replace(/\u00a0/g, '').trim()) { child.remove(); child = next; continue; }
        break;
      }
      if (child.nodeType !== 1) { child = next; continue; }
      if (stripDividerNode(child) || isEmptySpacer(child)) {
        child.style.setProperty('display', 'none', 'important');
        child = next;
        continue;
      }
      child.style.setProperty('margin-top', '0', 'important');
      if (child.tagName === 'DIV' && !child.matches('[data-mailai-history-header]')) {
        child.style.setProperty('padding-top', '0', 'important');
        trimLeadingGaps(child, depth + 1);
      }
      if (child.matches?.('[data-mailai-compact-header]')) {
        let after = child.nextSibling;
        let innerGuard = 0;
        while (after && innerGuard < 12) {
          innerGuard += 1;
          const afterNext = after.nextSibling;
          if (after.nodeType === 3 && !after.nodeValue.replace(/\u00a0/g, '').trim()) {
            after.remove(); after = afterNext; continue;
          }
          if (after.nodeType === 1 && (stripDividerNode(after) || isEmptySpacer(after))) {
            after.style.setProperty('display', 'none', 'important');
            after = afterNext; continue;
          }
          if (after.nodeType === 1) {
            after.style.setProperty('margin-top', '0', 'important');
            if (after.tagName === 'DIV') {
              after.style.setProperty('padding-top', '0', 'important');
              trimLeadingGaps(after, depth + 1);
            }
          }
          break;
        }
      }
      break;
    }
  };
  const stripPrecedingDividers = anchor => {
    let prev = anchor?.previousElementSibling;
    for (let steps = 0; prev && steps < 4; steps += 1, prev = prev.previousElementSibling) {
      if (isEmptySpacer(prev)) { prev.style.setProperty('display', 'none', 'important'); continue; }
      if (stripDividerNode(prev)) continue;
      if (prev.textContent.replace(/\u00a0/g, '').trim()) break;
    }
  };
  for (const header of doc.querySelectorAll('blockquote [data-mailai-history-header]')) {
    stripPrecedingDividers(header);
    let cur = header.parentElement;
    for (let depth = 0; cur && cur.tagName !== 'BLOCKQUOTE' && depth < 5; depth += 1, cur = cur.parentElement) {
      stripDividerNode(cur);
      stripPrecedingDividers(cur);
    }
  }
  const flattenQuoteAncestors = startNode => {
    // Strip redundant client-authored nested quote border-left wrappers (e.g.
    // Foxmail/Coremail chaining dozens of empty border-left divs around the
    // outermost blockquote) so collapsed threads never render a vertical barcode.
    for (let ancestor = startNode.parentElement; ancestor && ancestor !== doc.body && ancestor !== doc.documentElement; ancestor = ancestor.parentElement) {
      if (ancestor.tagName !== 'DIV') continue;
      const hasOtherContent = [...ancestor.childNodes].some(node => {
        if (node.nodeType === 3) return Boolean(node.nodeValue.replace(/\u00a0/g, '').trim());
        if (node.nodeType !== 1 || node === startNode || node.contains(startNode)) return false;
        if (isEmptySpacer(node) || view.getComputedStyle(node).display === 'none') return false;
        if (node.matches?.('img,table,iframe,video,audio,svg')) return true;
        return Boolean(node.textContent.replace(/\u00a0/g, '').trim() || node.querySelector?.('img,table,iframe,video,audio,svg'));
      });
      if (hasOtherContent) break;
      const aStyle = view.getComputedStyle(ancestor);
      if (aStyle.borderLeftStyle !== 'none' && parseFloat(aStyle.borderLeftWidth) > 0) {
        ancestor.style.setProperty('border-left', '0', 'important');
        ancestor.style.setProperty('padding-left', '0', 'important');
        ancestor.style.setProperty('margin-left', '0', 'important');
      } else if (parseFloat(aStyle.paddingLeft) > 0) {
        ancestor.style.setProperty('padding-left', '0', 'important');
      }
      if (parseFloat(aStyle.marginLeft) > 0) {
        ancestor.style.setProperty('margin-left', '0', 'important');
      }
    }
  };

  const attributionRe = /(?:写道\s*[:：]\s*$|wrote\s*:\s*$|原始邮件|Original\s+Message)/i;
  for (const bq of doc.querySelectorAll('blockquote')) {
    bq.removeAttribute('data-mailai-quote-sep');
    stripPrecedingDividers(bq);
    trimLeadingGaps(bq);
    if (bq.parentElement?.closest('blockquote') || bq.closest('[data-mailai-history-thread]')) continue;
    // Only collapse genuine quoted reply threads, not standalone editorial quotes.
    let attrNode = null;
    let prev = bq.previousElementSibling;
    for (let steps = 0; prev && steps < 3; steps += 1, prev = prev.previousElementSibling) {
      if (isEmptySpacer(prev) || view.getComputedStyle(prev).display === 'none') continue;
      const txt = prev.textContent.replace(/\u00a0/g, ' ').trim();
      if (txt.length <= 160 && attributionRe.test(txt)) attrNode = prev;
      break;
    }
    const nestedHeaders = [...bq.querySelectorAll('[data-mailai-history-header]')];
    const hasNestedQuote = Boolean(bq.querySelector('blockquote'));
    if (!nestedHeaders.length && !hasNestedQuote && !attrNode) continue;

    // Hide completely empty nested quote shells (e.g. 50+ empty reply divs/blockquotes
    // with no text or media) and flatten their empty border-left wrappers.
    const hasQuoteContent = Boolean(
      bq.textContent.replace(/\u00a0/g, '').trim()
      || bq.querySelector('img,table,iframe,video,audio,svg')
      || attrNode
    );
    if (!hasQuoteContent) {
      bq.style.setProperty('display', 'none', 'important');
      flattenQuoteAncestors(bq);
      continue;
    }

    const msgCount = Math.max(1, nestedHeaders.length, 1 + bq.querySelectorAll('blockquote').length);
    const primaryHeader = nestedHeaders.find(h => h.closest('blockquote') === bq) || null;
    const senders = [];
    for (const h of nestedHeaders) {
      const s = h.dataset.mailaiSender;
      if (s && !senders.includes(s)) senders.push(s);
    }
    let firstDate = primaryHeader?.dataset.mailaiDate || nestedHeaders[0]?.dataset.mailaiDate || '';
    let firstSubject = primaryHeader?.dataset.mailaiSubject || nestedHeaders[0]?.dataset.mailaiSubject || '';
    if (!senders.length && attrNode) {
      const txt = attrNode.textContent.replace(/\u00a0/g, ' ').trim();
      const zh = txt.match(/在\s*([^，,]+)[，,]\s*(.+?)\s*写道/);
      const en = txt.match(/On\s+(.+?),\s*(.+?)\s+wrote/i);
      const m = zh || en;
      if (m) {
        firstDate = firstDate || formatConciseDate(m[1]);
        const s = resolveKnownName(m[2].replace(/<[^>]+>/g, '').trim()).slice(0, 28);
        if (s) senders.push(s);
      }
    }

    const thread = doc.createElement('details');
    thread.setAttribute('data-mailai-history-thread', '');

    const summary = doc.createElement('summary');
    summary.className = 'mailai-thread-toggle';

    const chev = doc.createElement('span');
    chev.className = 'mailai-thread-chevron';
    chev.setAttribute('aria-hidden', 'true');
    const title = doc.createElement('b');
    title.textContent = msgCount > 1
      ? rt('read.historyThreadCount', 'History ({0})').replace('{0}', String(msgCount))
      : rt('read.historyThread', 'History');
    summary.append(chev, title);

    const hasMeta = Boolean(senders.length || firstDate || firstSubject);
    if (hasMeta) {
      const sep = doc.createElement('span');
      sep.className = 'mailai-thread-sep';
      sep.setAttribute('aria-hidden', 'true');
      summary.append(sep);
      if (senders.length) {
        const senderEl = doc.createElement('span');
        senderEl.className = 'mailai-thread-sender';
        senderEl.textContent = senders.length === 1
          ? senders[0]
          : rt('read.historyEtAl', '{0} et al.').replace('{0}', senders[0]);
        summary.append(senderEl);
      }
      if (firstDate) {
        const dateEl = doc.createElement('time');
        dateEl.className = 'mailai-thread-date';
        dateEl.textContent = firstDate;
        summary.append(dateEl);
      }
      if (firstSubject) {
        const subEl = doc.createElement('em');
        subEl.className = 'mailai-thread-subject';
        subEl.textContent = firstSubject;
        summary.append(subEl);
      }
    }

    // Simplify the first message's inner header disclosure to just "收发详情 ⌄"
    // because its sender/date/subject are already promoted into the thread bar.
    if (primaryHeader) {
      primaryHeader.setAttribute('data-mailai-compact-header', '');
      const innerSummary = primaryHeader.querySelector(':scope > summary');
      if (innerSummary) {
        innerSummary.replaceChildren();
        const toggle = doc.createElement('span');
        toggle.className = 'mailai-hist-more';
        toggle.textContent = rt('read.historyDetails', 'Details');
        innerSummary.append(toggle);
      }
      let cursor = primaryHeader;
      for (let up = 0; cursor && cursor !== bq && up < 4; up += 1, cursor = cursor.parentElement) {
        let after = cursor.nextElementSibling;
        for (let steps = 0; after && steps < 6; steps += 1) {
          const nextAfter = after.nextElementSibling;
          if (stripDividerNode(after) || isEmptySpacer(after)) {
            after.style.setProperty('display', 'none', 'important');
            after = nextAfter;
            continue;
          }
          after.style.setProperty('margin-top', '0', 'important');
          break;
        }
      }
    }

    bq.before(thread);
    thread.append(summary);
    if (attrNode && !primaryHeader) {
      attrNode.classList.add('mailai-thread-attr');
      bq.prepend(attrNode);
    } else if (attrNode && primaryHeader) {
      attrNode.style.setProperty('display', 'none', 'important');
    }
    thread.append(bq);

    flattenQuoteAncestors(thread);
    // Also flatten inline border-left/padding-left wrappers inside nested quotes
    // so expanding a 50-layer thread stays readable without hundreds of pixels of indent.
    for (const inner of bq.querySelectorAll('div')) {
      const iStyle = inner.style;
      if (iStyle && (iStyle.borderLeft || iStyle.borderLeftWidth)) {
        inner.style.setProperty('border-left', '0', 'important');
        inner.style.setProperty('padding-left', '0', 'important');
        inner.style.setProperty('margin-left', '0', 'important');
      }
    }
  }
};

window.MAILAI_READER_HISTORY_CSS = `
  [data-mailai-history-thread]{margin:22px 0 0;border:0;background:transparent}
  [data-mailai-history-thread]:not([open])>:not(summary),
  [data-mailai-history-header]:not([open])>:not(summary){display:none!important}
  [data-mailai-history-thread]>summary.mailai-thread-toggle{display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px 9px;min-width:0;max-width:100%;min-height:30px;padding:4px 8px 4px 2px;border:0;border-radius:7px;background:transparent;cursor:pointer;list-style:none;font-size:12.5px;line-height:1.45;color:var(--mailai-muted);user-select:none;transition:background-color 140ms ease,color 140ms ease}
  [data-mailai-history-thread]>summary.mailai-thread-toggle::-webkit-details-marker{display:none}
  [data-mailai-history-thread]>summary.mailai-thread-toggle:hover{background:color-mix(in srgb,var(--mailai-accent) 7%,transparent);color:var(--mailai-ink)}
  [data-mailai-history-thread]>summary.mailai-thread-toggle:focus-visible{outline:2px solid var(--mailai-accent);outline-offset:2px}
  .mailai-thread-toggle b{font-weight:620;color:var(--mailai-ink)}
  .mailai-thread-chevron{width:13px;height:13px;flex:none;background:var(--mailai-muted);transition:transform 160ms ease,background-color 140ms ease;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 6 8 10 12 6'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 6 8 10 12 6'/%3E%3C/svg%3E") center/contain no-repeat}
  .mailai-thread-toggle:hover .mailai-thread-chevron{background:var(--mailai-accent)}
  [data-mailai-history-thread][open] .mailai-thread-chevron{transform:rotate(180deg);background:var(--mailai-accent)}
  .mailai-thread-sep{width:1px;height:11px;flex:none;background:var(--mailai-line)}
  .mailai-thread-sender{color:var(--mailai-ink);font-weight:500}
  .mailai-thread-date{color:var(--mailai-muted);font-size:12px}
  .mailai-thread-subject{color:var(--mailai-muted);font-size:12px;font-style:normal;min-width:0;max-width:min(280px,100%);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  [data-mailai-history-thread]>blockquote{margin:6px 0 0!important;padding:12px 16px 14px!important;border:0!important;border-radius:8px!important;background:color-mix(in srgb,var(--mailai-ink) 2.5%,var(--mailai-paper))!important;opacity:.8;transition:opacity 160ms ease}
  [data-mailai-history-thread]>blockquote:is(:hover,:focus-within){opacity:.98}
  .mailai-thread-attr{margin:0 0 10px!important;font-size:12px!important;color:var(--mailai-muted)!important}
  [data-mailai-history-header]{margin:0 0 10px;padding:0;font-size:12.5px;color:var(--mailai-muted)}
  [data-mailai-history-header][data-mailai-compact-header]{margin:0 0 8px}
  [data-mailai-history-header]>summary{display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px 10px;cursor:pointer;list-style:none;color:inherit;font:inherit;min-height:24px;line-height:1.45;padding:1px 0;user-select:none}
  [data-mailai-history-header]>summary::-webkit-details-marker{display:none}
  [data-mailai-history-header]>summary:focus-visible{outline:2px solid var(--mailai-accent);outline-offset:2px;border-radius:6px}
  .mailai-hist-meta{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
  .mailai-hist-meta b{font-weight:580;color:var(--mailai-ink)}
  .mailai-hist-meta time,.mailai-hist-subject{color:var(--mailai-muted);font-size:12px;font-style:normal}
  .mailai-hist-subject{min-width:0;max-width:min(240px,100%);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .mailai-hist-more{display:inline-flex;align-items:center;gap:3px;flex:none;font-size:12px;font-weight:520;color:var(--mailai-accent);padding:2px 6px 2px 0;border-radius:6px;transition:background-color 140ms ease}
  [data-mailai-history-header]>summary:hover .mailai-hist-more{background:color-mix(in srgb,var(--mailai-accent) 10%,transparent);padding-inline:6px}
  .mailai-hist-more::after{content:"";width:11px;height:11px;background:currentColor;transition:transform 140ms ease;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 6 8 10 12 6'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 6 8 10 12 6'/%3E%3C/svg%3E") center/contain no-repeat}
  [data-mailai-history-header][open] .mailai-hist-more::after{transform:rotate(180deg)}
  [data-mailai-history-header]>div{margin:6px 0 10px;padding:9px 12px!important;border-radius:7px;background:color-mix(in srgb,var(--mailai-ink) 4%,var(--mailai-paper));font-size:12px;line-height:1.65;overflow-wrap:anywhere}
  blockquote{margin:16px 0 0!important;padding:12px 16px!important;border:0!important;border-radius:8px!important;background:color-mix(in srgb,var(--mailai-ink) 2.5%,var(--mailai-paper))!important;color:var(--mailai-muted)}
  blockquote blockquote{margin:24px 0 0!important;padding:0!important;border:0!important;border-radius:0!important;background:transparent!important;opacity:1!important;transition:none}
  @media(prefers-reduced-motion:reduce){.mailai-thread-toggle,.mailai-thread-chevron,[data-mailai-history-thread]>blockquote,.mailai-hist-more,.mailai-hist-more::after{transition:none}}
`;

window.mailaiMeltLightEmailPatches = (doc, parseColor, override) => {
  const nodes = [...doc.body.querySelectorAll('*')].slice(0, 3000);
  for (const node of nodes) {
    if (node.matches?.('img,svg,path,video,canvas,picture,source,table,td,th')) continue;
    const style = doc.defaultView.getComputedStyle(node);
    const bg = parseColor(style.backgroundColor);
    if (!bg || bg.alpha <= .9 || bg.rgb[0] < 250 || bg.rgb[1] < 250 || bg.rgb[2] < 250) continue;
    const hasBorder = ['Top','Right','Bottom','Left'].some(side =>
      style[`border${side}Style`] && style[`border${side}Style`] !== 'none' && parseFloat(style[`border${side}Width`]) > 0);
    const hasShadow = style.boxShadow && style.boxShadow !== 'none';
    if (!hasBorder && !hasShadow) override(node, 'background-color', 'transparent');
  }
};
