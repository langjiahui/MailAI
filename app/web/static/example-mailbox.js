/* A disposable reading exercise. No account identifiers, mailbox store,
 * assistant session, draft autosave, outgoing links or network requests. */
(() => {
  const host = document.getElementById('example-mailbox');
  const text = key => mailaiT('example.' + key) || MAILAI_UI_COPY['example.' + key][0];
  const label = key => '<span data-i18n="example.' + key + '">' + esc(text(key)) + '</span>';
  const examples = [
    {key:'club', icon:'file', time:'10:26', from:'bookclub@example.test'},
    {key:'meet', icon:'reply', time:'09:40', from:'lin@example.test'},
    {key:'risk', icon:'shield', time:'08:12', from:'gift@example.test'},
  ];
  let onClose, selected, draft, answered;
  const get = selector => host.querySelector(selector);
  function render() {
    const mail = examples[selected], key = mail.key;
    for (const [index, button] of [...host.querySelectorAll('[data-example]')].entries()) {
      button.setAttribute('aria-pressed', String(index === selected));
    }
    const article = get('article');
    article.innerHTML = `
      <h3>${label(key + 'Title')}</h3>
      <div class="example-sender">${label(key + 'Sender')} <span>${mail.from}</span></div>
      <p ${selected ? 'data-source tabindex="-1"' : ''}>${label(key + 'Body')}</p>
      ${selected ? '' : `<table><caption>${desktopIcon('file')}${label('sheet')}</caption>
        <thead><tr><th>${label('group')}</th><th>${label('seats')}</th><th>${label('joined')}</th></tr></thead>
        <tbody><tr><th>${label('morning')}</th><td>18</td><td>16</td></tr>
        <tr data-source tabindex="-1"><th>${label('afternoon')}</th><td>22</td><td>14</td></tr></tbody></table>`}
      <section class="example-question">
        <span class="companion-avatar" aria-hidden="true">${window.mailaiCompanionArt}</span>
        <div><b>${label('ask')}</b>
        <button id="example-ask" type="button" aria-controls="example-answer" aria-expanded="${answered}">
          ${label(key + 'Ask')}${desktopIcon('forward')}
        </button></div>
      </section>
      <div role="status" id="example-answer"></div>`;
    article.scrollTop = 0;
    get('#example-ask').onclick = () => {
      answered = !answered;
      get('#example-ask').setAttribute('aria-expanded', String(answered));
      get('[data-source]').classList.remove('example-source');
      answer();
      if (answered) get('#example-answer').scrollIntoView({block:'nearest'});
    };
    answer();
  }
  function answer() {
    const part = get('#example-answer');
    part.replaceChildren();
    get('.mail-companion').dataset.expression = answered ? 'joy' : '';
    if (!answered) return;
    const key = examples[selected].key;
    part.innerHTML = `<p>${label(key + 'Answer')}</p>
      <button id="example-source" type="button" class="first-link">${desktopIcon('search')}${label(selected ? 'source' : 'row')}</button>
      ${selected === 1 ? `<label>${label('draft')}<textarea rows="3" spellcheck="false" autocomplete="off"></textarea></label>` : ''}`;
    if (selected === 1) {
      const field = get('textarea');
      field.value = draft ?? text('reply');
      field.oninput = () => { draft = field.value; };
    }
    get('#example-source').onclick = () => {
      const source = get('[data-source]');
      source.classList.add('example-source');
      source.focus({preventScroll:true});
      source.scrollIntoView({block:'nearest'});
    };
  }
  function open(callback) {
    onClose = callback;
    selected = 0;
    answered = false;
    host.hidden = false;
    host.innerHTML = `
      <header>
        <div><h2 id="example-title" tabindex="-1">${label('title')}</h2><p>${label('notice')}</p></div>
        <button id="example-close" class="onboarding-submit" type="button">${label('connect')}${desktopIcon('forward')}</button>
      </header>
      <div class="example-columns">
        <nav aria-labelledby="example-title">
          ${examples.map(({key,icon,time}, index) => `<button type="button" data-example="${index}">
            <span>${desktopIcon(icon)}${label(key + 'Sender')}<time>${time}</time></span>
            <b>${label(key + 'Title')}</b>
          </button>`).join('')}
        </nav>
        <article></article>
      </div>`;
    get('nav').onclick = event => {
      const item = event.target.closest('[data-example]');
      if (!item || Number(item.dataset.example) === selected) return;
      selected = Number(item.dataset.example);
      answered = false;
      render();
    };
    get('#example-close').onclick = close;
    render();
  }
  function close() {
    if (host.hidden) return;
    host.hidden = true;
    host.replaceChildren();
    draft = undefined;
    onClose();
    onClose = null;
  }
  document.addEventListener('mailai:language-changed', () => {
    if (!host.hidden && selected === 1 && answered && draft === undefined) get('textarea').value = text('reply');
  });
  window.mailaiExample = {open, close};
})();
