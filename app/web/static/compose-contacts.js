/* Live composition recipients and their shared address-book sidebar. */
// The draft fields own the selection. Update rows in place to keep keyboard
// focus and scroll position across edits, filtering and To/Cc/Bcc switches.
function syncContactPicker() {
  if (!contactPickerTarget) return;
  const selected = new Set(recipientEmails(document.getElementById(contactPickerTarget).value));
  for (const button of document.querySelectorAll('#contact-center-list [data-contact-pick]')) {
    const checked = selected.has(button.dataset.contactPick.toLowerCase());
    if (button.getAttribute('aria-pressed') === String(checked)) continue;
    button.setAttribute('aria-pressed', String(checked));
    button.closest('.contact-center-item').classList.toggle('selected', checked);
  }
  mailaiBindUI(document.getElementById('contact-picker-count'), 'textContent', () =>
    selected.size ? mailaiTemplate`已选 ${selected.size} 位` : mailaiText('尚未选择'));
}

function revealContactTarget() {
  // The address block scrolls independently in short windows. Keep the
  // destination in view without moving focus out of the contact list.
  const input = document.getElementById(contactPickerTarget);
  if (!input || getComputedStyle(input).visibility === 'hidden') return;
  const row = input.closest('.compose-recipient-field');
  const host = row.closest('.compose-addresses');
  (row.offsetHeight <= host.clientHeight ? row : input).scrollIntoView({block:'nearest', inline:'nearest'});
}

const contactAddressResize = new ResizeObserver(() => {
  if (!contactPickerTarget) return;
  const center = document.getElementById('contact-center');
  if (!center.getClientRects().length) return;
  // WebKit leaves focus on the body after a pointer-activated button.
  if (document.activeElement === document.body || center.contains(document.activeElement)) revealContactTarget();
});

function setContactPickerTarget(target) {
  contactPickerTarget = target;
  if (target && target !== 'compose-to') document.querySelector('.compose-extra-recipients').open = true;
  for (const button of document.querySelectorAll('.recipient-book-button')) {
    button.setAttribute('aria-expanded', String(button.dataset.contactTarget === target));
  }
  for (const button of document.querySelectorAll('[data-picker-target]')) {
    button.setAttribute('aria-pressed', String(button.dataset.pickerTarget === target));
  }
  syncContactPicker();
  if (target) revealContactTarget();
}

function updateContactRecipients(contacts, toggle = false) {
  const input = document.getElementById(contactPickerTarget);
  if (!input || !contacts.length) return;
  if (contactCenterSession?.draft !== draftSession || contactAccountId() !== composeAccountId ||
      !document.body.classList.contains('compose-open')) {
    closeContactCenter();
    return toast(mailaiText('写信窗口或发件账号已变化，请重新选择收件人'), 'warn');
  }
  if (draftSession.busy || draftSession.closing || draftSession.switching || draftSession.canceled) return;
  // Remove only the clicked address. Select-all is additive, including when
  // the list is filtered and there is unfinished text in the field.
  const email = contacts[0].email.toLowerCase();
  if (toggle && recipientEmails(input.value).includes(email)) {
    input.value = splitRecipientTokens(input.value).filter(token => !recipientEmails(token).includes(email)).join(', ');
    input.dispatchEvent(new Event('input', {bubbles:true}));
  } else {
    appendRecipients(input, contacts);
  }
  input.dispatchEvent(new Event('change', {bubbles:true}));
  hideContactSuggestions();
  revealContactTarget();
}

// Reuse the account-scoped address book and its filters in the composer.
const contactCenterHome = document.createComment('contact-center');
document.getElementById('contact-center').before(contactCenterHome);
function dockContactCenter(docked) {
  const center = document.getElementById('contact-center');
  const card = center.querySelector('.contact-center-card');
  const editor = document.querySelector('#compose-modal > .compose-card');
  if (docked) {
    toggleComposeAiPanel(false);
    editor.after(center);
    contactAddressResize.observe(editor.querySelector('.compose-addresses'));
    editor.setAttribute('aria-owns', center.id);
    card.removeAttribute('aria-modal');
  } else {
    contactAddressResize.disconnect();
    contactCenterHome.after(center);
    editor.removeAttribute('aria-owns');
    card.setAttribute('aria-modal', 'true');
  }
  center.classList.toggle('attachment-center', !docked);
  center.classList.toggle('compose-contacts', docked);
  card.setAttribute('role', docked ? 'region' : 'dialog');
  document.getElementById('contact-picker-footer').classList.toggle('hidden', !docked);
}

document.getElementById('contact-center').addEventListener('keydown', event => {
  if (!contactPickerTarget || event.isComposing || !['ArrowDown','ArrowUp'].includes(event.key)) return;
  if (!event.target.matches('#contact-center-search, [data-contact-pick]')) return;
  const buttons = [...document.querySelectorAll('#contact-center-list:not([inert]) [data-contact-pick]')];
  const index = buttons.indexOf(event.target);
  const next = index + (event.key === 'ArrowDown' ? 1 : -1);
  if (next < -1 || !buttons.length) return;
  event.preventDefault();
  (next < 0 ? document.getElementById('contact-center-search') : buttons[next])?.focus();
});

document.getElementById('btn-apply-contacts').addEventListener('click', closeContactCenter);
document.querySelectorAll('[data-picker-target]').forEach(button => {
  button.addEventListener('click', () => setContactPickerTarget(button.dataset.pickerTarget));
});
document.querySelector('.compose-extra-recipients').addEventListener('toggle', event => {
  if (contactPickerTarget && !event.target.open) setContactPickerTarget('compose-to');
});

document.querySelectorAll('.contact-input').forEach(input => {
  input.addEventListener('focus', () => {
    if (contactPickerTarget && input.id !== contactPickerTarget) setContactPickerTarget(input.id);
    loadContactSuggestions(input);
  });
  input.addEventListener('input', () => {
    if (input.id === contactPickerTarget) syncContactPicker();
    clearTimeout(contactTimer);
    if (document.activeElement === input) contactTimer = setTimeout(() => loadContactSuggestions(input), 140);
  });
  input.addEventListener('change', () => { if (input.id === contactPickerTarget) syncContactPicker(); });
  input.addEventListener('keydown', event => {
    if (document.getElementById('contact-suggestions').classList.contains('hidden')) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); highlightContact(contactIndex + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); highlightContact(contactIndex - 1); }
    else if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); chooseContact(contactIndex); }
    else if (event.key === 'Escape') hideContactSuggestions();
  });
  input.addEventListener('blur', () => {
    input.value = normalizeRecipientText(input.value);
    queueDraftSave(); refreshComposeAiContext();
  });
});
document.querySelectorAll('.recipient-book-button').forEach(button => button.addEventListener('click', () => {
  if (button.dataset.contactTarget === contactPickerTarget) closeContactCenter();
  else openContactCenter(button.dataset.contactTarget);
}));
document.getElementById('contact-suggestions').addEventListener('mousedown', event => {
  const option = event.target.closest('.contact-option');
  if (option) { event.preventDefault(); chooseContact(Number(option.dataset.index)); }
});
document.addEventListener('mousedown', event => {
  if (!event.target.closest('.contact-input') && !event.target.closest('#contact-suggestions')) hideContactSuggestions();
});

globalThis.MailAIModules?.register('composeContacts', {
  syncContactPicker,
  setContactPickerTarget,
  updateContactRecipients,
  dockContactCenter,
});
