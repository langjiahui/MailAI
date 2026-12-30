// macOS 可强制常驻原生滚动槽；三栏改用不受系统设置影响的悬浮圆角指示器。
const MAIN_SCROLL_SELECTOR = '.sidebar, .email-list, .reading-pane';
const scrollIndicators = new WeakMap();
const scrollTimers = new WeakMap();

function ensureScrollIndicator(target) {
  let indicator = scrollIndicators.get(target);
  if (indicator) return indicator;
  indicator = document.createElement('span');
  indicator.className = 'mailai-scroll-indicator';
  indicator.setAttribute('aria-hidden', 'true');
  indicator.innerHTML = '<i></i>';
  document.body.appendChild(indicator);
  scrollIndicators.set(target, indicator);
  return indicator;
}

function syncScrollIndicator(target) {
  const indicator = ensureScrollIndicator(target);
  const rect = target.getBoundingClientRect();
  const overflow = target.scrollHeight - target.clientHeight;
  const inset = window.innerWidth <= 760 ? 9 : 13;
  const trackHeight = Math.max(0, rect.height - inset * 2);
  if (overflow <= 1 || trackHeight < 34 || rect.width <= 0 || rect.height <= 0) {
    indicator.hidden = true;
    indicator.classList.remove('is-visible');
    return;
  }
  indicator.hidden = false;
  // Fixed elements inherit body zoom in newer engines, while older native
  // WebKit reports them in unscaled coordinates. Measure the overlay itself
  // so positions, width and thumb travel use the same coordinate space.
  const cssWidth = Number.parseFloat(getComputedStyle(indicator).width);
  const zoom = indicator.getBoundingClientRect().width / cssWidth || 1;
  indicator.style.width = `${(window.innerWidth <= 760 ? 4 : 5) / zoom}px`;
  indicator.style.left = `${(rect.right - (window.innerWidth <= 760 ? 7 : 9)) / zoom}px`;
  indicator.style.top = `${(rect.top + inset) / zoom}px`;
  indicator.style.height = `${trackHeight / zoom}px`;
  const thumb = indicator.firstElementChild;
  const thumbHeight = Math.min(trackHeight, Math.max(34, trackHeight * target.clientHeight / target.scrollHeight));
  const travel = trackHeight - thumbHeight;
  const offset = travel * Math.min(1, Math.max(0, target.scrollTop / overflow));
  thumb.style.height = `${thumbHeight / zoom}px`;
  thumb.style.transform = `translateY(${offset / zoom}px)`;
}

function showScrollIndicator(target) {
  syncScrollIndicator(target);
  const indicator = scrollIndicators.get(target);
  if (!indicator || indicator.hidden) return;
  indicator.classList.add('is-visible');
  clearTimeout(scrollTimers.get(target));
  scrollTimers.set(target, setTimeout(() => {
    indicator.classList.remove('is-visible');
    scrollTimers.delete(target);
  }, 520));
}

function initMainScrollIndicators() {
  const targets = [...document.querySelectorAll(MAIN_SCROLL_SELECTOR)];
  targets.forEach(target => {
    target.addEventListener('scroll', () => showScrollIndicator(target), {passive:true});
  });
  // showScrollIndicator measures on demand. Hidden tracks need no geometry
  // during startup or when switching between the list and the reader.
  const syncAll = () => targets.forEach(target => {
    if (scrollIndicators.get(target)?.classList.contains('is-visible')) syncScrollIndicator(target);
  });
  let scrollIndicatorFrame = 0;
  const scheduleScrollIndicators = () => {
    if (scrollIndicatorFrame) return;
    // Defer floating indicator geometry outside ResizeObserver delivery to avoid WebKit layout loops.
    scrollIndicatorFrame = requestAnimationFrame(() => {
      scrollIndicatorFrame = 0;
      syncAll();
    });
  };
  window.addEventListener('resize', scheduleScrollIndicators, {passive:true});
  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(scheduleScrollIndicators);
    targets.forEach(target => observer.observe(target));
  }
}

initMainScrollIndicators();
