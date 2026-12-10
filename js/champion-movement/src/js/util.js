export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') node.innerHTML = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

/**
 * Animates a numeric text node from 0 to its current value (scoreboard
 * count-up). Non-numeric text and reduced-motion users are left untouched.
 * Any suffix after the number ("%", "/3", units) is preserved.
 */
export function animateCount(node, { duration = 700 } = {}) {
  if (!node) return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const text = node.textContent.trim();
  const m = /^(-?\d+(?:\.\d+)?)/.exec(text);
  if (!m) return;
  const target = parseFloat(m[1]);
  if (!Number.isFinite(target) || target === 0) return;
  const decimals = (m[1].split('.')[1] || '').length;
  const suffix   = text.slice(m[1].length);
  const t0 = performance.now();
  const tick = (now) => {
    const p = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - p, 3); // easeOutCubic
    node.textContent = (target * eased).toFixed(decimals) + suffix;
    if (p < 1) requestAnimationFrame(tick);
    else node.textContent = text; // restore exact original
  };
  requestAnimationFrame(tick);
}

export function uid() {
  return 'a' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function nowISO() { return new Date().toISOString(); }

export function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function ageFromDOB(dob) {
  if (!dob) return null;
  const d = new Date(dob);
  if (Number.isNaN(d.getTime())) return null;
  const now = new Date();
  let a = now.getFullYear() - d.getFullYear();
  const m = now.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) a--;
  return a;
}

export function escapeHTML(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/** Return YYYY-MM-DD for a Date in local time (avoids UTC drift from toISOString). */
export function ymd(date) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Monday-of-week for the given date (local time). */
export function startOfWeek(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  const dow = d.getDay(); // 0=Sun
  const diff = (dow === 0 ? -6 : 1 - dow);
  d.setDate(d.getDate() + diff);
  return d;
}

/** Add N days to a Date and return a new Date. */
export function addDays(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

/**
 * Weekday offsets from Monday for each weekly training frequency.
 *   1×: Mon
 *   2×: Mon, Wed
 *   3×: Mon, Wed, Fri
 *   4×: Mon, Tue, Thu, Fri
 */
export const WEEKDAY_PATTERNS = {
  1: [0],
  2: [0, 2],
  3: [0, 2, 4],
  4: [0, 1, 3, 4],
};

/**
 * Map a program day (weekNumber, dayNumber) to a calendar date.
 * Anchors the program's week 1 to the Monday of program.createdAt, then
 * places each day on the weekday dictated by the program's weekly frequency.
 */
export function programDayToDate(program, weekNumber, dayNumber) {
  const start = startOfWeek(new Date(program.createdAt));
  const freq = program?.skeleton?.weeklyFrequency;
  const pattern = WEEKDAY_PATTERNS[freq];
  const dayOffset = pattern?.[dayNumber - 1] ?? (dayNumber - 1);
  return addDays(start, (weekNumber - 1) * 7 + dayOffset);
}

export function debounce(fn, ms = 200) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// Build an option list element (<option> children) from strings or {value,label}.
export function options(items, selected) {
  return items.map(it => {
    const [value, label] = typeof it === 'string' ? [it, it] : [it.value, it.label];
    return el('option', { value, selected: String(value) === String(selected) ? 'selected' : null }, label);
  });
}
