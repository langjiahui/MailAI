/* Theme-aware 24-unit line art. Only names in this local catalogue may produce SVG. */
const {desktopIcon, xiaoyouIcon} = (() => {
  const ring = 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z';
  const bin = 'M3.5 6h17M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M5.5 6l1 13a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2l1-13';
  const paths = {
    pin:'M14 3l7 7-3 1-4 4-.4 4.6-9.2-9.2L9 10l4-4 1-3ZM9 15l-6 6',
    heart:'M20.6 5.9a5.3 5.3 0 0 0-7.5 0L12 7l-1.1-1.1a5.3 5.3 0 0 0-7.5 7.5L12 22l8.6-8.6a5.3 5.3 0 0 0 0-7.5Z',
    check:'M4 12l5 5L20 6',
    send:'M21 3 3 10l7 3 3 8 8-18ZM10 13 21 3',
    home:'M3 10.4a2 2 0 0 1 .75-1.56l7-5.6a2 2 0 0 1 2.5 0l7 5.6a2 2 0 0 1 .75 1.56V19a2 2 0 0 1-2 2h-4v-6a3 3 0 0 0-6 0v6H5a2 2 0 0 1-2-2Z',
    dress:'M8.5 3.5a3.5 3.5 0 0 0 7 0l5.8 2.8.7 5.2-4 .8V19a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19v-6.7l-4-.8.7-5.2Z',
    growth:'M12 21v-9C12 6 16 3 22 3c0 6-3.5 9-10 9M12 16C5.5 16 2 13 2 7c6 0 10 3 10 9ZM7 21h10',
    gift:'M4 12v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8M3 8h18v4H3zM12 8v13M12 8C4 8 4 3 7.5 3 10 3 12 8 12 8Zm0 0s2-5 4.5-5C20 3 20 8 12 8Z',
    lock:'M7.5 10V7a4.5 4.5 0 0 1 9 0v3M6.5 10h11a2.5 2.5 0 0 1 2.5 2.5v6a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 18.5v-6A2.5 2.5 0 0 1 6.5 10ZM12 14.5v2',
    seal:'M12 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM8 16l-1.5 6 5.5-2.8 5.5 2.8-1.5-6M9 10l2 2 4-4',
    smile: ring+'M8.5 10v.6m7-.6v.6M8.5 14a4.1 4.1 0 0 0 7 0',
    spark: 'M10 5c.9 5.7 2.3 7.1 8 8-5.7.9-7.1 2.3-8 8-.9-5.7-2.3-7.1-8-8 5.7-.9 7.1-2.3 8-8ZM19 2v5m-2.5-2.5h5',
    mail: 'M5 5h14a2.5 2.5 0 0 1 2.5 2.5v9A2.5 2.5 0 0 1 19 19H5a2.5 2.5 0 0 1-2.5-2.5v-9A2.5 2.5 0 0 1 5 5ZM3 7l7.8 5.8a2 2 0 0 0 2.4 0L21 7',
    book: 'M12 6C9 4 6 4 2 5v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1Zm0 0v14',
    task: 'M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9.5 3h5a1.5 1.5 0 0 1 0 3h-5a1.5 1.5 0 0 1 0-3ZM8.5 13l2.5 2.5 4.5-5',
    search: 'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM16 16l5 5',
    eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
    upload: 'M12 16V3m-5 5 5-5 5 5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
    copy: 'M8 10a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2ZM4 15a2 2 0 0 1-1-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 1',
    trash: bin+'M10 10v7m4-7v7',
    purge: bin+'M9.5 11l5 5m0-5-5 5',
    close: 'M5.5 5.5l13 13m0-13-13 13',
    plus: 'M12 4v16M4 12h16',
    more: 'M5 12h.1M12 12h.1M19 12h.1',
    back: 'M20 12H4m7-7-7 7 7 7',
    forward: 'M4 12h16m-7-7 7 7-7 7',
    previous: 'M15 5l-7 7 7 7',
    next: 'M9 5l7 7-7 7',
    up: 'M5 15l7-7 7 7',
    complete: ring+'M8 12l2.8 2.8 5.2-5.6',
    info: ring+'M12 11v5m0-9v.2',
    pending: ring+'M12 7v5l3.5 2',
    running: 'M21 12a9 9 0 1 1-9-9M16 4l.1.05M20 8l.05.1',
    skipped: ring+'M8 12h8',
    paused: ring+'M10 9v6m4-6v6',
    failed: ring+'M9 9l6 6m0-6-6 6',
    warning: 'M10.3 4.5a2 2 0 0 1 3.4 0l8 14a1.8 1.8 0 0 1-1.6 2.5H3.9a1.8 1.8 0 0 1-1.6-2.5ZM12 9v5m0 3v.15',
    down: 'M5 9l7 7 7-7',
    arrowUp: 'M12 20V4M5 11l7-7 7 7',
    arrowDown: 'M12 4v16m-7-7 7 7 7-7',
    sort: 'M8 20V4L4 8m12-4v16l4-4',
    external: 'M5.5 18.5 18.5 5.5M6 5.5h12.5V18',
    share: 'M21 5a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM9 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM21 19a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM8.6 10.5l6.8-4M8.6 13.5l6.8 4',
    download: 'M12 3v13m-5-5 5 5 5-5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
    refresh: 'M20.5 4v5h-5M3.5 20v-5h5M4 9a8.5 8.5 0 0 1 16.5 0M20 15a8.5 8.5 0 0 1-16.5 0',
    history: 'M3 4v5h5M3.4 9a9 9 0 1 1 .3 6.8M12 7.5V12l3.5 2.5',
    settings: 'M10.5 2h3l.9 2.6 2 .9 2.6-.7 2.1 3.6-1.8 2V13.6l1.8 2-2.1 3.6-2.6-.7-2 .9-.9 2.6h-3l-.9-2.6-2-.9-2.6.7-2.1-3.6 1.8-2v-3.2l-1.8-2L5 4.8l2.6.7 2-.9ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z',
    account: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21v-1c0-4 3.4-6 8-6s8 2 8 6v1',
    contacts: 'M7 3h11a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM3 8h3m-3 8h3M15 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Zm-6.5 7c.7-3.6 7.3-3.6 8 0',
    users: 'M13 8a3.8 3.8 0 1 1-7.6 0A3.8 3.8 0 1 1 13 8ZM2 20c0-3.8 3.1-5.7 7.2-5.7s7.3 1.9 7.3 5.7M16 4.5a3.7 3.7 0 0 1 0 7.1m2 3q4 1 4 5.4',
    shield: 'M12 2.5 20 6v5c0 5-3.3 8.5-8 10.5C7.3 19.5 4 16 4 11V6ZM8.5 12l2.3 2.3 4.9-5.1',
    edit: 'M4 15.5 16.2 3.3a2.5 2.5 0 0 1 3.5 3.5L7.5 19 3 20ZM14.5 5l3.5 3.5',
    compose: 'M4 15.5 16.2 3.3a2.5 2.5 0 0 1 3.5 3.5L7.5 19 3 20ZM14.5 5l3.5 3.5M12 20h9',
    calendar: 'M6 5h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3ZM8 3v4m8-4v4M3 10h18M7 14h3m4 0h3M7 17.5h3',
    file: 'M6 2.5h8l5 5v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2ZM13 3v5.5h5.5M8 13h7m-7 4h5',
    folder: 'M2.5 6A2 2 0 0 1 4.5 4H9l2.5 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2ZM3 10h18',
    star: 'm12 2.5 3 6 6.6 1-4.8 4.7 1.1 6.6-5.9-3.1-5.9 3.1 1.1-6.6-4.8-4.7 6.6-1Z',
    bookmark: 'M5 5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-4.5L5 21Z',
    bell: 'M5.5 9a6.5 6.5 0 1 1 13 0c0 5 2.2 5 2.2 7a1 1 0 0 1-1 1H4.3a1 1 0 0 1-1-1c0-2 2.2-2 2.2-7ZM9.5 20a3 3 0 0 0 5 0',
    archive: 'M4 3.5h16a1 1 0 0 1 1 1v4H3v-4a1 1 0 0 1 1-1Zm.5 5v10a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-10M10 13h4',
    tag: 'M3 5a2 2 0 0 1 2-2h7l8.5 8.5a2 2 0 0 1 0 2.8l-6.2 6.2a2 2 0 0 1-2.8 0L3 12ZM9 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0Z',
    filter: 'M3 4h18v1.5l-7 8V19l-4 2v-7.5l-7-8Z',
    sliders: 'M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Zm7 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z',
    link: 'M10 13.5a4.8 4.8 0 0 0 6.8 0l3.1-3.1A4.8 4.8 0 0 0 13.1 3.6L11.5 5.2M14 10.5a4.8 4.8 0 0 0-6.8 0l-3.1 3.1a4.8 4.8 0 0 0 6.8 6.8l1.6-1.6',
    attach: 'm20.5 11-8.8 8.8a5.7 5.7 0 1 1-8-8l9-9a3.8 3.8 0 0 1 5.4 5.4l-8.9 8.9a1.9 1.9 0 0 1-2.7-2.7l8.1-8.1',
    list: 'M3 6l2 2 4-5m3 3h9M3 13h4m5 0h9M3 20h4m5 0h9',
    help: ring+'M9 9a3 3 0 1 1 4.8 2.4Q12 12.6 12 14m0 3v.2',
    eyeOff: 'M3 3l18 18M9 5.5A10 10 0 0 1 12 5c6.5 0 10 7 10 7l-2 3M5.5 7.5A16 16 0 0 0 2 12s3.5 7 10 7a10 10 0 0 0 4.5-1M10 10a3 3 0 0 0 4 4',
    reply: 'M9 5 3 11l6 6M3 11h9c6 0 9 3 9 8',
    replyAll: 'M8 6l-5 5 5 5m6-10-5 5 5 5m-5-5h5a7 7 0 0 1 7 7',
    forwardMail: 'm15 5 6 6-6 6m6-6h-9c-6 0-9 3-9 8',
    undo: 'M4 4v6h6M4 10a9 9 0 1 1 1.5 8',
    keyboard: 'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM6 9h.2m3.8 0h.2m3.6 0h.2m3.8 0h.2M6 12h.2m3.8 0h.2m3.6 0h.2m3.8 0h.2M8 15h8',
    image: 'M6 3.5h12A3.5 3.5 0 0 1 21.5 7v10a3.5 3.5 0 0 1-3.5 3.5H6A3.5 3.5 0 0 1 2.5 17V7A3.5 3.5 0 0 1 6 3.5ZM3 17l5-5 4 4 4-5 5 5M10.5 8.5a1 1 0 1 1-2 0 1 1 0 1 1 2 0Z',
    chat: 'M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-6 4V7a3 3 0 0 1 3-3ZM7 9h10M7 13h6',
    chart: 'M4 3v16a1 1 0 0 0 1 1h16M9 15v-4m5 4V5m5 10V8',
    briefcase: 'M4 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2ZM8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M2 11q10 5 20 0M12 13v2',
    inbox: 'M3 9l8-5.5a2 2 0 0 1 2 0L21 9v9.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 9l8 5.5a2 2 0 0 0 2 0L21 9',
    rules: 'M3 6h18M3 12h10M3 18h7m4-1 2.5 2.5 5-6',
    rss: 'M4 5a15 15 0 0 1 15 15M4 11a9 9 0 0 1 9 9M6 19a1 1 0 1 1-2 0 1 1 0 1 1 2 0Z',
    selectAll: 'M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3ZM7.5 12l3 3 6-6',
    activity: 'M2 12h5l3-9 4 18 3-9h5',
    blocked: ring+'M5.7 5.7l12.6 12.6',
    alert: 'M12 5v9m0 4v.4',
    sourceCode: 'M8 7l-5 5 5 5m8-10 5 5-5 5m-3-14-2 18',
    cloud: 'M7 19a5 5 0 1 1 1-10 6 6 0 0 1 11 2 4 4 0 0 1-1 8H7Z',
    processor: 'M8 6h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Zm2 4h4v4h-4ZM10 3v3m4-3v3m-4 12v3m4-3v3M3 10h3m-3 4h3m12-4h3m-3 4h3',
    monitor: 'M5 3.5h14a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3v-8a3 3 0 0 1 3-3ZM12 17.5V21m-5 0h10',
    phone: 'M8 2.5h8a2.5 2.5 0 0 1 2.5 2.5v14a2.5 2.5 0 0 1-2.5 2.5H8A2.5 2.5 0 0 1 5.5 19V5A2.5 2.5 0 0 1 8 2.5ZM11 18h2',
    importMail: 'M12 2v10m-4-4 4 4 4-4M6 6H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-1M3 12h4l3 3h4l3-3h4',
    server: 'M5 3h14a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm0 9a2 2 0 0 0-2 2v5a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5a2 2 0 0 0-2-2M7 7.5h.5m-.5 9h.5',
    exchange: 'M4 7h15m-4-4 4 4-4 4M20 17H5m4-4-4 4 4 4',
    summary: 'M3 5h18M3 12h18M3 19h11'
  };
  const render = (name, companion) => {
    if (typeof name !== 'string' || !Object.hasOwn(paths, name)) return '';
    const identity = companion ? 'class="xiaoyou-icon" data-xy-icon' : 'class="desktop-icon" data-icon';
    return `<svg ${identity}="${name}" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="${name === 'more' ? 3.4 : 1.8}" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
  };
  // The bundle runs after the shell markup. Keep static controls and dynamic views in sync.
  if (typeof document !== 'undefined') {
    for (const svg of document.querySelectorAll('svg.desktop-icon[data-icon]:empty')) {
      const name = svg.dataset.icon;
      if (!Object.hasOwn(paths, name)) continue;
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.innerHTML = `<path d="${paths[name]}"/>`;
    }
  }
  return {desktopIcon: name => render(name, false), xiaoyouIcon: name => render(name, true)};
})();

// The same local SVG supplies the native cursor and the individual joints.
// Until every layer is ready the native cursor stays on.
function xiaoyouPatHand() {
  const hand=document.createElement('span');
  hand.className='xiaoyou-pat-hand';
  hand.popover='manual';
  hand.setAttribute('aria-hidden','true');
  const wrist=document.createElement('span'),palm=document.createElement('span');
  wrist.append(palm);
  hand.append(wrist);
  // These float in screen space, independent of the angle of the wrist.
  const hearts=document.createElement('i');
  hearts.className='pat-hearts';
  hearts.innerHTML=xiaoyouIcon('heart').repeat(3);
  for(const heart of hearts.children)heart.classList.add('pat-heart');
  hand.append(hearts);
  for(const name of ['thumb','palm','little','ring','middle','index','bridge','cuff']) {
    const layer=new Image();
    layer.alt='';
    layer.className='pat-'+name;
    layer.src='/static/assets/xiaoyou-pat.svg#pat-'+name;
    palm.append(layer);
  }
  return {hand,wrist,hearts,ready:Promise.all([...palm.children].map(layer=>layer.decode()))};
}
