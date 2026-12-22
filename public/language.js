import { LANGUAGE_KEY, getLocale, t, setLocale, readLanguagePreference, clearLanguagePreference, formatDate } from '../src/utils/localization.js';
import { translateInterfaceText } from '../src/utils/interface-copy.js';

// This adapter translates allowlisted interface copy, never query/form values or
// arbitrary provider prose. Existing elements stay in place to retain focus,
// native handlers, Saved IDs, selection, composition and browser history.
const originalText = new WeakMap(), originalAttributes = new WeakMap();
const providerSelector = '[data-provider-text], .resource-row__service strong, .resource-row__place, .resource-row__access, .directory-record__summary, .directory-record > header h2 a, .directory-record > header span, .directory-record__facts strong, .directory-record__facts p, .directory-global-result > span > strong, .directory-global-result > span > span, #service .legal-hero h1, #service .legal-hero__lede, .service-facts dd, .service-before-you-go dd';
const ignoredSelector = 'script, style, noscript, textarea, input, code, pre, [data-language-control], [data-language-notice], [data-i18n-en], [data-i18n], [data-rwn-label]';
const pending = new Set();
const pendingAttributes = new Set();
let scheduled = false, languageClearFailed = false;
const originalTitle = document.title;

function translateNode(node) {
  const parent = node.parentElement;
  if (!parent || !node.textContent.trim()) return;
  const old = originalText.get(node), current = node.textContent;
  const source = old && current === old.rendered ? old.source : current;
  if (!old && getLocale() === 'en') return;
  if (parent.closest(ignoredSelector) || parent.closest(providerSelector)) return;
  const rendered = parent.closest('.is-access-details') ? source.replace(/^(.+) details$/, (_, service) => t('detailsFor', {service})) : parent.closest('.resource-row__aid, .directory-global-result > small')
    ? source.split(/( · )/).map(part => translateInterfaceText(part, getLocale())).join('')
    : translateInterfaceText(source, getLocale());
  if (rendered === current && !old) return;
  originalText.set(node, { source, rendered });
  if (current !== rendered) { node.textContent = rendered; parent.lang = getLocale(); }
}
function translateAttributes(element) {
  if (element.closest('[data-provider-text], [data-language-control]')) return;
  let values = originalAttributes.get(element);
  if (!values && getLocale() === 'en') return;
  for (const name of ['aria-label', 'placeholder', 'title']) {
    const current = element.getAttribute(name);
    if (current === null) continue;
    const old = values?.get(name), source = old && current === old.rendered ? old.source : current;
    const rendered = translateInterfaceText(source, getLocale());
    if (!old && current === rendered) continue;
    if (!values) { values = new Map(); originalAttributes.set(element, values); }
    values.set(name, { source, rendered });
    if (current !== rendered) element.setAttribute(name, rendered);
  }
}
function localize(root) {
  if (!root?.isConnected) return;
  if (root.nodeType === Node.TEXT_NODE) { translateNode(root); return; }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
  if (root.matches?.(providerSelector) && !root.hasAttribute('lang')) root.lang = 'en';
  for (const provider of root.querySelectorAll(providerSelector)) if (!provider.hasAttribute('lang')) provider.lang = 'en';
  if (root.matches?.('option:not([value])')) root.value = root.textContent;
  for (const option of root.querySelectorAll('option:not([value])')) option.value = option.textContent;
  const selector = '[aria-label], [placeholder], [title], [data-i18n], [data-i18n-en], time[datetime]';
  const elements = root.matches?.(selector) ? [root, ...root.querySelectorAll(selector)] : root.querySelectorAll(selector);
  for (const element of elements) {
    if (element.matches('[data-language-control], [data-language-control] *')) continue;
    const key = element.dataset?.i18n;
    const explicit = getLocale() === 'es' ? element.dataset?.i18nEs : element.dataset?.i18nEn;
    if (key || explicit !== undefined) {
      const value = key ? t(key) : explicit;
      element.lang = getLocale();
      const attribute = element.dataset.i18nAttr;
      if (attribute && ['aria-label', 'placeholder', 'title'].includes(attribute)) { if (element.getAttribute(attribute) !== value) element.setAttribute(attribute, value); }
      else if (element.textContent !== value) element.textContent = value;
    }
    translateAttributes(element);
    if (element.matches('time[data-local-date][datetime], time.resource-row__reviewed[datetime]')) { const value = formatDate(element.getAttribute('datetime')); if (element.textContent !== value) element.textContent = value; }
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) translateNode(walker.currentNode);
}
function bindLanguage(select) {
  if (select.dataset.languageBound) return;
  select.dataset.languageBound = 'true'; select.disabled = false;
  select.addEventListener('change', () => { languageClearFailed = false; setLocale(select.value); });
}
function bindLanguageHelp(info) {
  const close = () => { info.open = false; };
  info.addEventListener('keydown', event => {
    if (!info.open || event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    close();
    info.querySelector('summary').focus({ preventScroll: true });
  });
  info.addEventListener('focusout', event => {
    if (event.relatedTarget && !info.contains(event.relatedTarget)) close();
  });
  document.addEventListener('click', event => {
    if (info.open && !info.contains(event.target)) close();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) close(); });
}

function syncLanguage() {
  const title = originalTitle.split(' | ').map(part => translateInterfaceText(part, getLocale())).join(' | ');
  if (document.title !== title) document.title = title;
  const select = document.querySelector('[data-language-control] select');
  if (select) { bindLanguage(select); select.value = getLocale(); }
  const notice = document.querySelector('[data-language-notice]');
  if (notice) {
    const value = t(languageClearFailed ? 'languageClearFailed' : 'translationScope');
    if (notice.textContent !== value) notice.textContent = value;
    notice.hidden = false;
  }
}

// An aria-label update (notably during map and search gestures) needs only that
// element. Never walk its descendants or rewrite the document title for it.
function collect(changes) {
  for (const change of changes) {
    if (change.type === 'attributes') {
      if (getLocale() === 'es' || originalAttributes.has(change.target)) pendingAttributes.add(change.target);
    } else if (change.type === 'childList') {
      for (const node of change.addedNodes) pending.add(node);
    } else pending.add(change.target);
  }
}
function update() {
  scheduled = false;
  collect(observer.takeRecords());
  observer.disconnect();
  if (pending.has(document.body)) {
    syncLanguage();
    localize(document.body);
  } else {
    for (const root of pending) localize(root);
    for (const element of pendingAttributes) if (element.isConnected) translateAttributes(element);
  }
  pending.clear();
  pendingAttributes.clear();
  observer.observe(document.body, watch);
}
function queue() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(update);
}
function interfaceOriginalText(element) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let value = '';
  while (walker.nextNode()) {
    const node = walker.currentNode, previous = originalText.get(node);
    value += previous && previous.rendered === node.textContent ? previous.source : node.textContent;
  }
  return value;
}
window.RWNLanguage = Object.freeze({ t, getLocale, originalText: interfaceOriginalText, translate: (value) => translateInterfaceText(value, getLocale()) });
window.addEventListener('rwn:languagechange', () => { pending.add(document.body); queue(); });
window.addEventListener('storage', event => { if (event.key === LANGUAGE_KEY || event.key === null) setLocale(readLanguagePreference(), { persist: false }); });
document.addEventListener('click', event => {
  if (event.target.closest?.('#clearBrowserData') && (languageClearFailed = !clearLanguagePreference())) {
    const notice = document.querySelector('[data-language-notice]');
    if (notice) { notice.hidden = false; notice.textContent = t('languageClearFailed'); }
  }
});
const watch = { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-label', 'placeholder', 'title'] };
const observer = new MutationObserver(changes => {
  collect(changes);
  if (pending.size || pendingAttributes.size) queue();
});
const info = document.querySelector('.rwn-language-info');
if (info) bindLanguageHelp(info);
setLocale(readLanguagePreference(), { persist: false });
observer.observe(document.body, watch);
