'use strict';

const shell = document.querySelector('#shell');
const dialog = document.querySelector('#dialog');
const notice = document.querySelector('#notice');
const params = new URLSearchParams(location.search);
const isPublic = params.has('salon') || params.has('stylist');
const number = new Intl.NumberFormat('fa-IR');
const calendar = new Intl.DateTimeFormat('fa-IR-u-ca-persian', { dateStyle: 'full', timeZone: 'UTC' });
const days = [['5', 'شنبه'], ['6', 'یکشنبه'], ['0', 'دوشنبه'], ['1', 'سه‌شنبه'], ['2', 'چهارشنبه'], ['3', 'پنجشنبه'], ['4', 'جمعه']];
const icons = {
  home: '<path d="m3 10 9-7 9 7v10H3z"/><path d="M9 20v-6h6v6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h2m4 0h2"/>',
  people: '<circle cx="9" cy="8" r="3"/><path d="M3 21v-2a6 6 0 0 1 12 0v2m1-16a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5v2"/>',
  link: '<path d="m10 14 4-4m-6 7-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m2 8a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-1 1" transform="translate(1 1) scale(.91)"/>'
};
const nav = [['home', 'پیشخوان', 'home'], ['hours', 'ساعت کاری', 'clock'], ['slots', 'نوبت‌ها', 'calendar'], ['team', 'مدیریت سالن', 'people'], ['links', 'لینک‌های رزرو', 'link']];
let state = {};
let section = 'home';
let noticeTimer;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
const icon = name => `<span class="icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg></span>`;
const button = (label, action, kind = '') => `<button class="button ${kind}" type="button" data-action="${action}">${label}</button>`;
const money = amount => ` ${number.format(amount)} تومان`.trim();
const showDate = date => calendar.format(new Date(` ${date}T00:00:00Z`.trim()));
const weekIndex = item => days.findIndex(([day]) => day === (item.day ?? String((new Date(item.date).getUTCDay() + 6) % 7)));
const weekday = item => days[weekIndex(item)][1];
const dayField = () => `<label>روز هفته<select name="day">${days.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></label>`;
const timeRange = item => `<bdi>${esc(item.start)}</bdi> تا <bdi>${esc(item.end)}</bdi>`;
const row = (body, action = '') => `<div class="row"><div>${body}</div>${action}</div>`;
const title = (heading, description = '') => `<div class="page-head"><h2>${heading}</h2><p>${description}</p></div>`;
const field = (label, name, type = 'text', attrs = '') => `<label>${label}<input required name="${name}" type="${type}" ${attrs}></label>`;
const submit = label => `<button type="submit" class="button primary">${label}</button>`;
const brand = '<a class="brand" href="/"><span class="seal" aria-hidden="true">❖</span><span><strong>آریایی</strong><small>مدیریت سالن و رزرو نوبت</small></span></a>';

function setTheme(theme) {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  localStorage.setItem('aryayi-theme', theme);
}
setTheme(localStorage.getItem('aryayi-theme') || 'system');

function toast(message) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  noticeTimer = setTimeout(() => { notice.textContent = ''; }, 4300);
}

async function api(action, values = {}) {
  const response = await fetch(action ? '/api' : `/api${isPublic ? location.search : ''}`, action ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...values })
  } : {});
  const data = await response.json().catch(() => null);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    const help = document.querySelector('#server-help');
    help.querySelector('a').search = location.search;
    help.hidden = false;
    throw new Error('سرور ثبت‌نام و رزرو در این آدرس فعال نیست. سایت را روی 127.0.0.1:8000 باز کن.');
  }
  document.querySelector('#server-help').hidden = true;
  if (!response.ok) throw new Error(data.error || 'درخواست انجام نشد. دوباره امتحان کن.');
  return data;
}

async function refresh() {
  state = await api();
  render();
}

function render() {
  const theme = `<select class="theme" aria-label="حالت نمایش" id="theme"><option value="system">حالت دستگاه</option><option value="light">روشن</option><option value="dark">تیره</option></select>`;
  if (isPublic) {
    shell.innerHTML = `<div class="public"><header class="top">${brand}<div class="top-actions">${theme}${state.phone ? button('خروج', 'customerLogout') : button('ورود با موبایل', 'phone')}</div></header>
      <main class="main">${publicPage()}</main></div>`;
  } else {
    const user = state.user;
    const [, label, symbol] = nav.find(([key]) => key === section);
    shell.innerHTML = `<div class="layout">
      <button class="mobile-menu" type="button" aria-controls="salon-menu" aria-expanded="false">
        ${icon(symbol)}<span>منو <small>${label}</small></span>
      </button>
      <aside class="rail" id="salon-menu">${brand}
      <nav class="nav" aria-label="پنل سالن">${nav.map(([key, label, symbol]) => `<button type="button" data-action="nav:${key}" ${section === key ? 'aria-current="page"' : ''}>${icon(symbol)}${label}</button>`).join('')}</nav>
      <footer class="rail-footer">
        <span>آریایی · نسخهٔ ۱.۰.۰</span>
        <span>سازنده: بهنود گلعذار</span>
      </footer>
      </aside>
      <div class="content"><header class="top"><strong>${esc(state.salon?.name || 'پنل مدیریت سالن')}</strong><div class="top-actions">${theme}${user ? button('خروج', 'logout') : button('ورود', 'login')}${user ? '' : button('ثبت‌نام', 'register', 'primary')}</div></header>
      <main class="main">${dashboard()}</main></div></div>`;
  }
  document.querySelector('#theme').value = localStorage.getItem('aryayi-theme') || 'system';
}

function dashboard() {
  if (section !== 'home' && !state.salon) {
    return `<section class="card">${title(nav.find(item => item[0] === section)[1], 'برای استفاده از این بخش، ابتدا سالن خود را فعال کنید.')}<div class="actions">${button(state.user ? 'ساخت سالن' : 'ثبت‌نام آرایشگر', state.user ? 'salon' : 'register', 'primary')}</div></section>`;
  }
  switch (section) {
    case 'hours': return hoursPage();
    case 'slots': return slotsPage();
    case 'team': return teamPage();
    case 'links': return linksPage();
    default: return homePage();
  }
}

function homePage() {
  const user = state.user;
  const heading = user ? `سلام، ${esc(user.first)}` : 'مدیریت نوبت، با آریایی';
  const stats = [
    ['calendar', 'نوبت‌های ثبت‌شده', state.bookings?.length ?? 0],
    ['clock', 'بازه‌های نوبت من', user?.slots.length ?? 0],
    ['people', 'آرایشگران سالن', state.members?.length ?? 0]
  ];
  return `<section class="hero"><div class="ornament" aria-hidden="true"></div><div class="hero-copy">
    <div class="eyebrow">سامانهٔ رزرو آرایشگاه</div><h1>${heading}</h1>
    <p>ساعت کاری‌ات را مشخص کن و لینک رزرو را برای مشتری‌ها بفرست.</p>
    ${button(state.salon ? 'مدیریت نوبت‌ها' : user ? 'ساخت سالن' : 'ثبت‌نام آرایشگر', state.salon ? 'nav:slots' : user ? 'salon' : 'register', 'gold')}
  </div></section>
  <section class="grid" aria-label="آمار سالن">${stats.map(([symbol, label, value]) => `<div class="card stat">${icon(symbol)}<span class="muted">${label}</span><strong>${number.format(value)}</strong></div>`).join('')}</section>
  <div class="split"><section class="card"><div class="card-title"><h2>آخرین رزروها</h2>${button('همهٔ نوبت‌ها', 'nav:slots')}</div>${bookingList((state.bookings || []).slice(-4).reverse(), true)}</section>
  <section class="card links"><span class="link-icon">${icon('link')}</span><h2>لینک رزرو شما</h2><p class="muted">مشتری‌ها از این لینک ساعت آزاد را انتخاب می‌کنند و هزینهٔ نوبت را می‌پردازند.</p>
  ${button(state.salon ? 'دیدن لینک‌های رزرو' : 'فعال‌سازی سالن', state.salon ? 'nav:links' : user ? 'salon' : 'register')}</section></div>`;
}

function hoursPage() {
  return ` ${title('ساعت کاری', 'برای هر روز هفته، ساعت شروع و پایان کار را تعیین کنید. ساعات بر اساس زمان ایران هستند.')}
    <div class="split"><section class="card"><form data-form="hours">${dayField()}
    <div class="fields">${field('شروع کار', 'start', 'time', 'value="08:00"')}${field('پایان کار', 'end', 'time', 'value="22:00"')}</div>${submit('ذخیرهٔ ساعت کاری')}</form></section>
    <section class="card"><h3>برنامهٔ هفتگی من</h3>${days.map(([key, label]) => {
    const hours = state.user.hours[key];
    return row(esc(label), hours ? `<span>${timeRange({ start: hours[0], end: hours[1] })}</span>` : '<small>تعریف نشده</small>');
  }).join('')}</section></div>`;
}

function slotsPage() {
  const slots = [...state.user.slots].sort((a, b) => weekIndex(a) - weekIndex(b) || a.start.localeCompare(b.start));
  const booked = new Set(state.bookings.filter(item => new Date(` ${item.date}T${item.start}+03:30`.trim()) > new Date()).map(item => item.id));
  return ` ${title('نوبت‌ها', 'روز هفته، ساعت و قیمت را انتخاب کنید. این بازه هر هفته تکرار می‌شود.')}
    <div class="split"><section class="card"><h3 class="card-title">تعریف نوبت</h3><form data-form="slot">
      ${dayField()}<div class="fields">${slotTimeFields('شروع نوبت', 'start', '۱۰')}${slotTimeFields('پایان نوبت', 'end', '۱۲')}</div>
      ${field('قیمت به تومان', 'price', 'text', 'class="price-input" dir="ltr" inputmode="numeric" autocomplete="off" aria-describedby="price-words"')}
      <output id="price-words" class="muted" aria-live="polite"></output>${submit('افزودن نوبت')}
    </form></section><section class="card"><h3 class="card-title">بازه‌های نوبت من</h3>${slots.length ? slots.map(slot => row(
    `<strong>${weekday(slot)}</strong><p class="muted">${timeRange(slot)} · ${money(slot.price)}</p>`,
    booked.has(slot.id) ? '<span class="pill">رزرو شده</span>' : button('حذف', `remove:${slot.id}`)
  )).join('') : '<p class="empty">هنوز نوبتی تعریف نشده است.</p>'}</section></div>
    <section class="card"><h3 class="card-title">رزروهای ثبت‌شده</h3>${bookingList(state.bookings.slice().reverse(), true)}</section>`;
}

function slotTimeFields(label, name, example) {
  const attributes = 'dir="ltr" inputmode="numeric" maxlength="2" autocomplete="off"';
  return `<fieldset class="slot-time"><legend>${label}</legend><div class="fields">
    ${field('ساعت', name + 'Hour', 'text', ` ${attributes} pattern="[0-9۰-۹٠-٩]|[01۰۱٠١][0-9۰-۹٠-٩]|[2۲٢][0-3۰-۳٠-٣]" title="ساعت از ۰ تا ۲۳" placeholder="${example}"`)}
    ${field('دقیقه', name + 'Minute', 'text', ` ${attributes} pattern="[0-9۰-۹٠-٩]|[0-5۰-۵٠-٥][0-9۰-۹٠-٩]" title="دقیقه از ۰ تا ۵۹" placeholder="۰۰"`)}
  </div></fieldset>`;
}

function bookingList(items, showPhone = false) {
  return items.length ? items.map(item => row(
    `<strong>${esc(item.name)} · ${showDate(item.date)}</strong><p class="muted">${timeRange(item)} · ${money(item.price)}${showPhone ? ` · <bdi>${esc(item.phone)}</bdi>` : ''}</p>${item.booked_on ? `<small>ثبت رزرو در ${showDate(item.booked_on)}</small>` : ''}`,
    `<span class="pill">کد پیگیری <bdi>${esc(item.ref)}</bdi></span>`
  )).join('') : '<p class="empty">هنوز رزروی ثبت نشده است.</p>';
}

function teamPage() {
  return ` ${title('مدیریت سالن', esc(state.salon.name))}<section class="card"><div class="card-title"><h3>آرایشگران سالن</h3>
    ${state.owner ? button('افزودن آرایشگر · ۹۹٬۰۰۰ تومان', 'member', 'primary') : ''}</div>
    ${state.members.map(member => row(`<strong>${esc(member.first)} ${esc(member.last)}</strong><p class="muted"><bdi>${esc(member.username)}</bdi></p>`,
    `<span class="pill">${member.username === state.salon.owner ? 'مدیر سالن' : 'آرایشگر'}</span>`)).join('')}</section>`;
}

function bookingUrl(type, slug) {
  return ` ${location.origin}/?${type}=${encodeURIComponent(slug)}`.trim();
}

function linksPage() {
  const links = [['لینک سالن', bookingUrl('salon', state.salon.slug)], ['لینک شخصی من', bookingUrl('stylist', state.user.username)]];
  if (state.owner) state.members.filter(member => member.username !== state.user.username).forEach(member =>
    links.push([`لینک ${member.first} ${member.last}`, bookingUrl('stylist', member.username)]));
  return ` ${title('لینک‌های رزرو', 'لینک سالن همهٔ آرایشگران را نمایش می‌دهد. لینک شخصی مستقیماً نوبت‌های همان آرایشگر را باز می‌کند.')}
    <section class="card">${links.map(([name, url]) => row(`<strong>${esc(name)}</strong><p><a href="${esc(url)}" dir="ltr">${esc(url)}</a></p>`, button('کپی لینک', `copy:${esc(url)}`))).join('')}</section>`;
}

function publicPage() {
  if (!state.salon) return `<section class="card"><h2>صفحهٔ رزرو</h2><p class="error">${esc(state.error || 'در حال دریافت اطلاعات…')}</p></section>`;
  return `<section class="hero"><div class="ornament" aria-hidden="true"></div><div class="hero-copy"><div class="eyebrow">رزرو نوبت</div><h1>${esc(state.salon)}</h1>
    <p>آرایشگر و زمان دلخواهتان را انتخاب کنید. برای ثبت نوبت، شمارهٔ موبایل لازم است.</p></div></section>
    ${state.members.map(member => `<section class="card"><h2 class="card-title">${esc(member.first)} ${esc(member.last)}</h2>
      ${member.slots.length ? [...member.slots].sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)).map(slot => row(
    `<strong>${weekday(slot)}</strong><p class="muted">${timeRange(slot)} · ${money(slot.price)}</p>`, button('انتخاب نوبت', `book:${slot.id}`, 'primary')
  )).join('') : '<p class="empty">در حال حاضر نوبت آزادی وجود ندارد.</p>'}</section>`).join('')}
    ${state.phone ? `<section class="card"><h2 class="card-title">رزروهای من</h2>${bookingList(state.bookings)}</section>` : ''}`;
}

function modal(heading, content) {
  dialog.innerHTML = `<div class="card-title"><h2 id="modal-title">${heading}</h2>${button('بستن', 'close')}</div>${content}<p class="error" role="alert"></p>`;
  dialog.setAttribute('aria-labelledby', 'modal-title');
  if (!dialog.open) dialog.showModal();
  dialog.querySelector('input')?.focus();
}

function accountFields(newAccount) {
  const username = field('نام کاربری', 'username', 'text', 'dir="auto" autocomplete="username" maxlength="300"');
  const password = field(newAccount ? 'رمز عبور (حداقل ۸ نویسه)' : 'رمز عبور', 'password', 'password',
    newAccount ? 'class="latin" minlength="8" autocomplete="new-password"' : 'class="latin" autocomplete="current-password"');
  if (!newAccount) return username + password;
  return `<div class="fields">${field('نام', 'first')}${field('نام خانوادگی', 'last')}${username}${password}
    ${field('ایمیل', 'email', 'email')}${mobileField()}</div>${field('آدرس', 'address')}`;
}

function mobileField(value = '') {
  return field('شمارهٔ موبایل', 'phone', 'tel', `autocomplete="tel" inputmode="tel" placeholder="09123456789" maxlength="11" value="${esc(value)}"`);
}

function form(action, fields, label) {
  return `<form data-form="${action}">${fields}${submit(label)}</form>`;
}

let pendingBooking;
let payment;

function paymentModal(action, values, amount, description) {
  payment = { action, values };
  modal('درگاه پرداخت آزمایشی', `<p>${description}</p><p><strong>مبلغ پرداخت · ${money(amount)}</strong></p><p class="muted">پرداخت شبیه‌سازی می‌شود و مبلغی از حساب بانکی برداشت نمی‌شود.</p>
    ${form('payment', '', 'تأیید پرداخت آزمایشی')}`);
}

function beginBooking(id, expectedDate) {
  const member = state.members.find(item => item.slots.some(slot => slot.id === id));
  const slot = member?.slots.find(item => item.id === id);
  if (!slot || (expectedDate && slot.date !== expectedDate)) throw new Error('این نوبت دیگر قابل رزرو نیست.');
  if (!state.phone) {
    pendingBooking = [id, slot.date];
    modal('ورود با موبایل', form('code', mobileField(), 'دریافت کد تأیید آزمایشی'));
    return;
  }
  paymentModal('book', { stylist: member.username, id, date: slot.date }, slot.price, ` ${esc(member.first)} ${esc(member.last)} · ${weekday(slot)} پیش رو · ${timeRange(slot)}`);
}

async function handleAction(action) {
  const separator = action.indexOf(':');
  const key = separator < 0 ? action : action.slice(0, separator);
  const value = separator < 0 ? '' : action.slice(separator + 1);
  switch (key) {
    case 'nav':
      section = value;
      render();
      window.scrollTo(0, 0);
      break;
    case 'close': dialog.close(); break;
    case 'login': modal('ورود آرایشگر', form('login', accountFields(false), 'ورود')); break;
    case 'register': modal('ثبت‌نام آرایشگر', form('register', accountFields(true), 'ساخت حساب')); break;
    case 'member': modal('افزودن آرایشگر', form('member', accountFields(true), 'ادامه به پرداخت آزمایشی')); break;
    case 'salon':
      modal('ساخت سالن', form('salon', field('نام سالن', 'name', 'text', 'maxlength="80"') +
        field('شناسهٔ انگلیسی برای لینک سالن', 'slug', 'text', 'class="latin" maxlength="30" placeholder="my-salon"') +
        '<p class="muted">هزینهٔ فعال‌سازی سالن · ۴۹۰٬۰۰۰ تومان</p>', 'ادامه به پرداخت آزمایشی'));
      break;
    case 'phone':
      pendingBooking = undefined;
      modal('ورود با موبایل', form('code', mobileField(), 'دریافت کد تأیید آزمایشی'));
      break;
    case 'book': beginBooking(value); break;
    case 'copy':
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(value);
        toast('لینک کپی شد.');
      } else {
        modal('کپی لینک رزرو', `<input aria-label="لینک رزرو" dir="ltr" readonly value="${esc(value)}">`);
        dialog.querySelector('input').select();
      }
      break;
    case 'remove':
      if (confirm('این بازهٔ نوبت حذف شود؟')) {
        await api('removeSlot', { id: value });
        await refresh();
        toast('نوبت حذف شد.');
      }
      break;
    case 'logout':
    case 'customerLogout':
      await api(key);
      section = 'home';
      await refresh();
      break;
  }
}

function latinDigits(value) {
  return value.replace(/[۰-۹٠-٩]/g, digit => String(digit.charCodeAt(0) & 15));
}

function priceInWords(amount) {
  const small = ['','یک','دو','سه','چهار','پنج','شش','هفت','هشت','نه','ده','یازده','دوازده','سیزده','چهارده','پانزده','شانزده','هفده','هجده','نوزده'];
  const tens = ['','','بیست','سی','چهل','پنجاه','شصت','هفتاد','هشتاد','نود'];
  const hundreds = ['','صد','دویست','سیصد','چهارصد','پانصد','ششصد','هفتصد','هشتصد','نهصد'];
  const words = [];
  for (const [size, unit] of [[1000000, ' میلیون'], [1000, ' هزار'], [1, '']]) {
    const group = Math.floor(amount / size) % 1000;
    if (!group) continue;
    const remainder = group % 100;
    const tail = remainder < 20 ? [small[remainder]] : [tens[Math.floor(remainder / 10)], small[remainder % 10]];
    words.push([hundreds[Math.floor(group / 100)], ...tail].filter(Boolean).join(' و ') + unit);
  }
  return (words.join(' و ') || 'صفر') + ' تومان';
}

document.addEventListener('input', event => {
  const input = event.target;
  if (!input.matches('.price-input')) return;
  const value = latinDigits(input.value);
  const digitsAfterCursor = value.slice(input.selectionStart).replace(/\D/g, '').length;
  const digits = value.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  input.value = digits.replace(/\B(?=(\d{3})+(?!\d))/g, '٬').replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[digit]);
  let cursor = input.value.length;
  for (let remaining = digitsAfterCursor; remaining > 0 && cursor > 0;) {
    if (input.value[--cursor] !== '٬') remaining--;
  }
  input.setSelectionRange(cursor, cursor);
  const amount = Number(digits);
  const error = amount > 100000000 ? 'سقف قیمت صد میلیون تومان است.' : '';
  input.setCustomValidity(error);
  document.querySelector('#price-words').textContent = error || (digits ? priceInWords(amount) : '');
});

document.addEventListener('change', event => {
  if (event.target.id === 'theme') setTheme(event.target.value);
});
document.addEventListener('click', event => {
  const menu = shell.querySelector('.mobile-menu');
  if (event.target.closest('.mobile-menu')) {
    menu.setAttribute('aria-expanded', String(menu.getAttribute('aria-expanded') === 'false'));
    return;
  }
  if (!event.target.closest('#salon-menu')) menu?.setAttribute('aria-expanded', 'false');
  const target = event.target.closest('[data-action]');
  if (target) {
    const fromMobileMenu = target.closest('#salon-menu') && menu?.getAttribute('aria-expanded') === 'true';
    handleAction(target.dataset.action).then(() => {
      if (fromMobileMenu) shell.querySelector('.mobile-menu')?.focus({ preventScroll: true });
    }).catch(error => toast(error.message));
  }
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || dialog.open) return;
  const menu = shell.querySelector('.mobile-menu[aria-expanded="true"]');
  if (!menu || !menu.getClientRects().length) return;
  menu.setAttribute('aria-expanded', 'false');
  menu.focus();
});
document.addEventListener('submit', async event => {
  const target = event.target;
  const action = target.dataset.form;
  if (!action) return;
  event.preventDefault();
  const values = Object.fromEntries(new FormData(target));
  if (action === 'slot') {
    for (const time of ['start', 'end']) {
      const hour = latinDigits(values[time + 'Hour']).padStart(2, '0');
      const minute = latinDigits(values[time + 'Minute']).padStart(2, '0');
      values[time] = ` ${hour}:${minute}`.trim();
      delete values[time + 'Hour'];
      delete values[time + 'Minute'];
    }
    values.price = latinDigits(values.price).replace(/٬/g, '');
  }
  if (values.phone) values.phone = latinDigits(values.phone);
  if (values.code) values.code = latinDigits(values.code);
  const control = target.querySelector('[type=submit]');
  control.disabled = true;
  try {
    if (action === 'salon' || action === 'member') {
      const isSalon = action === 'salon';
      paymentModal(action, values, isSalon ? 490000 : 99000, isSalon ? 'فعال‌سازی سالن' : 'افزودن آرایشگر به سالن');
      return;
    }
    if (action === 'code') {
      const { code } = await api('code', values);
      alert(`کد تأیید آزمایشی آریایی: ${code}`);
      modal('تأیید شمارهٔ موبایل', form('verify',
        `<input type="hidden" name="phone" value="${esc(values.phone)}">` +
        field('کد تأیید شش‌رقمی', 'code', 'text', 'class="latin" inputmode="numeric" maxlength="6" autocomplete="one-time-code"'),
        'تأیید و ورود') + button('تغییر شماره / دریافت کد جدید', 'phone'));
      return;
    }
    if (action === 'payment') {
      await api(payment.action, { ...payment.values, paid: true });
      if (payment.action === 'salon') section = 'team';
    } else {
      await api(action, values);
    }
    if (dialog.open) dialog.close();
    await refresh();
    if (action === 'verify' && pendingBooking) {
      const selection = pendingBooking;
      pendingBooking = undefined;
      beginBooking(...selection);
    }
    toast(action === 'payment' && payment.action === 'book' ? 'رزرو ثبت شد. کد پیگیری را در «رزروهای من» ببینید.' : 'عملیات انجام شد.');
  } catch (error) {
    const feedback = dialog.open && dialog.querySelector('.error');
    if (feedback) feedback.textContent = error.message;
    else toast(error.message);
  } finally {
    control.disabled = false;
  }
});

render();
refresh().catch(error => {
  if (isPublic) {
    state.error = error.message;
    render();
  } else {
    toast('اتصال به سرور آریایی برقرار نشد.');
  }
});
