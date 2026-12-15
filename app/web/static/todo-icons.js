const todoIcon = (() => {
  // All glyphs share the same 24-unit grid and inherit the theme's stroke.
  const paths = {
    sent: 'm3 10 18-7-7 18-3-8-8-3Zm8 3L21 3',
    bell: 'M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3Zm4 10a3.5 3.5 0 0 0 6 0M12 2v1',
    check: 'M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9Zm-13 0 3 3 5-6',
    list: 'm2 6 2 2 4-5M11 6h10M3 13h4m4 0h10M3 19h4m4 0h10',
    parcel: 'm12 2 9 4.8v10.4L12 22l-9-4.8V6.8L12 2Zm0 20V11.6L3 6.8m9 4.8 9-4.8M7.5 4.4l9 4.8',
    contract: 'M14 2H5a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8l-7-6Zm0 0v6h7M8 13h8m-8 4h7',
    signed:
      'M10 21H5a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v7M7 7h9m-9 4h5m1.5 7.5 6-6a1.7 1.7 0 0 1 2.4 2.4l-6 6-3.4 1 1-3.4Z',
    reply: 'M3 11V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-2M3 6l9 6 9-6M7 13l-4 4 4 4m-4-4h7q4 0 4 4',
    project: 'M3 3v16a2 2 0 0 0 2 2h16M7 16v-3m5 3V9m5 7v-5M7 9l5-5 4 3 5-5m-4 0h4v4',
    review:
      'M9 18H7l-4 3V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5M7 8h9m-9 4h3m10 4a4 4 0 1 1-8 0 4 4 0 1 1 8 0Zm-1 3 3 3',
    meeting:
      'M21 11V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h6M7 2v4m10-4v4M3 9h18m1 8a5 5 0 1 1-10 0 5 5 0 1 1 10 0Zm-5-2v2.5l2 1',
    calendar: 'M7 2v4m10-4v4M3 9h18M5 4h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z',
    arrow: 'm9 6 6 6-6 6',
    link: 'M10 13a5 5 0 0 0 7 .5l3-3a5 5 0 0 0-7-7L11 6m3 5a5 5 0 0 0-7-.5l-3 3a5 5 0 0 0 7 7l2-2.5',
    mail: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM2 6l10 7L22 6',
    back: 'm9 5-7 7 7 7m-7-7h12q7 0 7 7',
    draft: 'M12 2q1 9 10 10-9 1-10 10Q11 13 2 12 11 11 12 2Z',
    history: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM12 6v6l4 2.5',
    reload: 'M21 4v6h-6M3 20v-6h6M3 10a9.2 9.2 0 0 1 17.7-1M21 14a9.2 9.2 0 0 1-17.7 1',
    copy: 'M9 7V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-3M5 8h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z',
    more: 'M4 12h.1M12 12h.1M20 12h.1',
  };
  return (name) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
})();
