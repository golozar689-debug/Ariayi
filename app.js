'use strict';

const shell = document.querySelector('#shell');
const dialog = document.querySelector('#dialog');
const notice = document.querySelector('#notice');
const params = new URLSearchParams(location.search);
const isBookingLink = params.has('salon') || params.has('stylist');
const isPublic = document.body.hasAttribute('data-customer-panel') || isBookingLink;
const number = new Intl.NumberFormat('fa-IR');
const calendar = new Intl.DateTimeFormat('fa-IR-u-ca-persian', { dateStyle: 'full', timeZone: 'UTC' });
const calendarMonth = new Intl.DateTimeFormat('fa-IR-u-ca-persian', { year: 'numeric', month: 'long', timeZone: 'UTC' });
const calendarDay = new Intl.DateTimeFormat('fa-IR-u-ca-persian', { day: 'numeric', timeZone: 'UTC' });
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
let loading = true;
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
const customerBrand = '<a class="brand" href="/PanelM/"><img class="seal" src="/favicon.svg" alt="" width="48" height="48"><span><strong>آریایی</strong><small>رزرو نوبت</small></span></a>';

function setTheme(theme) {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  localStorage.setItem('aryayi-theme', theme);
}
setTheme(localStorage.getItem('aryayi-theme') || 'system');

function toast(message, error = false) {
  clearTimeout(noticeTimer);
  notice.dataset.kind = error ? 'error' : 'success';
  notice.textContent = message;
  noticeTimer = setTimeout(() => { notice.textContent = ''; }, 4300);
}

async function api(action, values = {}) {
  const endpoint = isPublic ? '/api/customer' : '/api/stylist';
  const query = !action ? location.search : '';
  const response = await fetch(endpoint + query, action ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...values })
  } : { cache: 'no-store' });
  const data = await response.json().catch(() => null);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    const help = document.querySelector('#server-help');
    if (help) help.hidden = false;
    throw new Error('ارتباط با سرور آریایی برقرار نشد.');
  }
  const help = document.querySelector('#server-help');
  if (help) help.hidden = true;
  if (!response.ok) throw new Error(data.error || 'درخواست انجام نشد. دوباره امتحان کن.');
  return data;
}

async function refresh() {
  state = await api();
  loading = false;
  render();
}

function render() {
  const theme = `<select class="theme" aria-label="حالت نمایش" id="theme"><option value="system">حالت دستگاه</option><option value="light">روشن</option><option value="dark">تیره</option></select>`;
  if (isPublic) {
    shell.innerHTML = `<div class="public"><header class="top">${customerBrand}<div class="top-actions">${theme}${state.phone ? button('خروج', 'customerLogout') : button('ورود یا ثبت‌نام با موبایل', 'phone')}</div></header>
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
  if (loading) return skeleton();
  if (section !== 'home' && !state.salon && !(section === 'links' && state.user)) {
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
    ['clock', 'بازه‌های نوبت من', user?.slots?.length ?? 0],
    ['people', 'آرایشگران سالن', state.members?.length ?? 0]
  ];
  return `<section class="hero"><div class="ornament" aria-hidden="true"></div><div class="hero-copy">
    <div class="eyebrow">سامانهٔ رزرو آرایشگاه</div><h1>${heading}</h1>
    <p>ساعت کاری‌ات را مشخص کن و لینک رزرو را برای مشتری‌ها بفرست.</p>
    ${button(state.salon ? 'مدیریت نوبت‌ها' : user ? 'ساخت سالن' : 'ثبت‌نام آرایشگر', state.salon ? 'nav:slots' : user ? 'salon' : 'register', 'gold')}
  </div></section>
  <section class="grid" aria-label="آمار سالن">${stats.map(([symbol, label, value]) => `<div class="card stat">${icon(symbol)}<span class="muted">${label}</span><strong>${number.format(value)}</strong></div>`).join('')}</section>
  <div class="split"><section class="card"><div class="card-title"><h2>آخرین رزروها</h2>${button('همهٔ نوبت‌ها', 'nav:slots')}</div>${bookingList((state.bookings || []).slice(-4).reverse(), true)}</section>
  <section class="card links"><span class="link-icon">${icon('link')}</span><h2>لینک رزرو شما</h2><p class="muted">مشتری‌ها از این لینک ساعت آزاد را انتخاب می‌کنند و نوبت می‌گیرند.</p>
  ${button(user ? 'دیدن لینک‌های رزرو' : 'ثبت‌نام آرایشگر', user ? 'nav:links' : 'register')}</section></div>`;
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
    `<strong>${esc(item.name)} · ${showDate(item.date)}</strong><p class="muted">${timeRange(item)} · ${money(item.price)}${item.payment_status === 'not_collected' ? ' · بدون پرداخت آنلاین' : ''}${showPhone ? ` · <bdi>${esc(item.phone)}</bdi>` : ''}</p>${item.booked_on ? `<small>ثبت رزرو در ${showDate(item.booked_on)}</small>` : ''}`,
    `<span class="pill">کد پیگیری <bdi>${esc(item.ref)}</bdi></span>`
  )).join('') : '<p class="empty">هنوز رزروی ثبت نشده است.</p>';
}

function teamPage() {
  return ` ${title('مدیریت سالن', esc(state.salon.name))}<section class="card"><div class="card-title"><h3>آرایشگران سالن</h3>
    ${state.owner ? button(state.free_booking ? 'افزودن آرایشگر · رایگان' : 'افزودن آرایشگر · ۹۹٬۰۰۰ تومان', 'member', 'primary') : ''}</div>
    ${state.members.map(member => row(`<strong>${esc(member.first)} ${esc(member.last)}</strong><p class="muted"><bdi>${esc(member.username)}</bdi></p>`,
    `<span class="pill">${member.username === state.salon.owner ? 'مدیر سالن' : 'آرایشگر'}</span>`)).join('')}</section>`;
}

function bookingUrl(type, slug) {
  return `${location.origin}/PanelM/?${type}=${encodeURIComponent(slug)}`;
}

function linksPage() {
  const links = [['لینک شخصی من', bookingUrl('stylist', state.user.username)]];
  if (state.salon) links.push(['لینک سالن', bookingUrl('salon', state.salon.slug)]);
  if (state.owner) state.members.filter(member => member.username !== state.user.username).forEach(member =>
    links.push([`لینک ${member.first} ${member.last}`, bookingUrl('stylist', member.username)]));
  return ` ${title('لینک‌های رزرو', state.salon ? 'لینک سالن همهٔ آرایشگران را نمایش می‌دهد. لینک شخصی مستقیماً نوبت‌های همان آرایشگر را باز می‌کند.' : 'پس از فعال‌سازی سالن و ثبت ساعت‌ها، مشتریان می‌توانند با همین لینک نوبت بگیرند.')}
    <section class="card">${links.map(([name, url]) => row(`<strong>${esc(name)}</strong><p><a href="${esc(url)}" dir="ltr">${esc(url)}</a></p>`, button('کپی لینک', `copy:${esc(url)}`))).join('')}</section>`;
}

function skeleton() {
  return '<section class="card skeleton" role="status" aria-label="در حال دریافت اطلاعات"><span></span><span></span><span></span></section>';
}

function publicPage() {
  if (loading) return skeleton();
  if (state.error) return `<section class="card"><p class="error" role="alert">${esc(state.error)}</p>${button('تلاش دوباره', 'refresh')}</section>`;
  if (!isBookingLink) {
    return `<section class="card"><h1>پنل مشتری</h1><p>برای گرفتن نوبت جدید، لینک رزرو سالن یا آرایشگر را باز کنید.</p></section>
      ${state.phone ? customerBookings() : ''}`;
  }
  const names = state.members.map(member => `${esc(member.first)} ${esc(member.last)}`).join('، ');
  return `<section class="hero"><div class="ornament" aria-hidden="true"></div><div class="hero-copy"><div class="eyebrow">رزرو نوبت</div><h1>${esc(state.salon || 'صفحهٔ آرایشگر')}</h1>
    <p>${names}</p>
    ${!state.salon ? '<p>اطلاعات سالن هنوز ثبت نشده است.</p>' : !state.phone ? button('ورود با شمارهٔ همراه', 'phone', 'gold') : button('به‌روزرسانی نوبت‌ها', 'refresh', 'gold')}</div></section>
    ${state.phone && state.salon ? state.members.map(customerSchedule).join('') : ''}
    ${state.phone ? customerBookings() : ''}`;
}

function customerSchedule(member) {
  const slots = [...member.slots].sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  const dates = [...new Set(slots.map(slot => slot.date))];
  const hours = days.filter(([day]) => member.hours[day]).map(([day, label]) => {
    const [start, end] = member.hours[day];
    return `<li>${label} · ${timeRange({ start, end })}</li>`;
  }).join('');
  return `<section class="card schedule">
    <h2 class="card-title">${esc(member.first)} ${esc(member.last)}</h2>
    ${hours ? `<details class="working-hours"><summary>روزها و ساعت‌های کاری</summary><ul>${hours}</ul></details>` : ''}
    ${dates.length ? `${bookingCalendar(dates)}
      ${dates.map((date, index) => `<div data-slot-date="${date}" ${index ? 'hidden' : ''}>
        ${slots.filter(slot => slot.date === date).map(slot => row(
          `<strong>${timeRange(slot)}</strong><p class="muted">${money(slot.price)}</p>`,
          slot.booked || (slot.held && !slot.resume) ? `<button class="button" type="button" disabled>${slot.booked ? 'رزروشده' : 'در انتظار پرداخت'}</button>`
            : button(slot.resume ? 'ادامهٔ پرداخت' : 'انتخاب نوبت', `book:${slot.id}:${slot.date}`, 'primary')
        )).join('')}</div>`).join('')}` : '<p class="empty">فعلاً زمانی برای رزرو ثبت نشده است.</p>'}
  </section>`;
}

function bookingCalendar(dates) {
  const firstDay = new Date(`${state.today}T00:00:00Z`);
  const nextFourWeeks = Array.from({ length: 28 }, (_, offset) =>
    new Date(firstDay.getTime() + offset * 86400000).toISOString().slice(0, 10));
  const months = new Map();
  for (const date of [...new Set([...nextFourWeeks, ...dates])].sort()) {
    const iso = new Date(`${date}T00:00:00Z`);
    const month = calendarMonth.format(iso);
    if (!months.has(month)) months.set(month, []);
    months.get(month).push({ date, iso });
  }
  return `<div class="booking-calendars" aria-label="تقویم شمسی نوبت‌ها">
    ${[...months].map(([month, entries]) => `<section class="booking-calendar">
      <h3>${month}</h3>
      <div class="calendar-days">
        ${['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'].map(day => `<span aria-hidden="true">${day}</span>`).join('')}
        ${entries.map(({ date, iso }) => {
          const label = calendarDay.format(iso);
          const column = (iso.getUTCDay() + 1) % 7 + 1;
          const row = 2 + Math.floor(((iso - entries[0].iso) / 86400000 + (entries[0].iso.getUTCDay() + 1) % 7) / 7);
          return `<button type="button" class="calendar-day" style="grid-area:${row} / ${column}" data-booking-date="${date}"
            aria-label="${showDate(date)}" aria-pressed="${date === dates[0]}" ${dates.includes(date) ? '' : 'disabled'}>${label}</button>`;
        }).join('')}
      </div>
    </section>`).join('')}
  </div>`;
}

function customerBookings() {
  return `<section class="card"><h2 class="card-title">رزروهای من</h2>${bookingList(state.bookings.slice().reverse())}</section>`;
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

let payment;
let resendTimer;
const resendAt = new Map();

function paymentModal(action, values, amount, description) {
  payment = { action, values };
  const label = !amount ? 'ثبت رزرو' : state.free_booking ? 'ثبت بدون پرداخت' : state.demo ? 'تأیید پرداخت آزمایشی' : 'تأیید و انتقال به درگاه';
  modal(state.free_booking ? 'تأیید ثبت' : 'خلاصهٔ پرداخت', `<p>${description}</p><p><strong>${state.free_booking ? 'فعلاً بدون پرداخت آنلاین' : 'مبلغ پرداخت · ' + money(amount)}</strong></p>
    ${form('payment', '', label)}`);
}

function beginBooking(id, date) {
  const matches = slot => slot.id === id && slot.date === date;
  const member = state.members.find(item => item.slots.some(matches));
  const slot = member?.slots.find(matches);
  if (!slot || slot.booked || (slot.held && !slot.resume)) throw new Error('این نوبت دیگر قابل رزرو نیست.');
  paymentModal('book', { stylist: member.username, id, date }, slot.price,
    `${esc(state.salon)} · ${esc(member.first)} ${esc(member.last)} · ${showDate(date)} · ${timeRange(slot)}`);
}

function showCodeForm(phone) {
  modal('تأیید شمارهٔ موبایل', `<p>کد شش‌رقمی شمارهٔ <bdi>${esc(phone)}</bdi> را وارد کنید.</p>` +
    form('verify', `<input type="hidden" name="phone" value="${esc(phone)}">` +
      field('کد تأیید', 'code', 'text', 'class="latin" inputmode="numeric" minlength="6" maxlength="6" autocomplete="one-time-code"'),
      'تأیید و ورود') +
    `<div class="actions">${button('ارسال مجدد کد', `resend:${phone}`)}${button('تغییر شماره', 'phone')}</div>`);
  const resend = dialog.querySelector('[data-action^="resend:"]');
  clearInterval(resendTimer);
  const tick = () => {
    const seconds = Math.max(0, Math.ceil(((resendAt.get(phone) || 0) - Date.now()) / 1000));
    resend.disabled = seconds > 0;
    resend.textContent = seconds ? `ارسال مجدد در ${number.format(seconds)} ثانیه` : 'ارسال مجدد کد';
    if (!seconds || !dialog.open || !resend.isConnected) clearInterval(resendTimer);
  };
  resendTimer = setInterval(tick, 1000);
  tick();
}

async function requestCode(phone) {
  if ((resendAt.get(phone) || 0) > Date.now()) {
    showCodeForm(phone);
    return;
  }
  const { code, retry_after: retryAfter } = await api('code', { phone });
  resendAt.set(phone, Date.now() + retryAfter * 1000);
  if (code) alert(`کد تأیید آزمایشی آریایی: ${code}`);
  showCodeForm(phone);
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
    case 'member': modal('افزودن آرایشگر', form('member', accountFields(true), state.free_booking ? 'ادامه' : 'ادامه به پرداخت')); break;
    case 'salon':
      modal('ساخت سالن', form('salon', field('نام سالن', 'name', 'text', 'maxlength="80"') +
        field('شناسهٔ انگلیسی برای لینک سالن', 'slug', 'text', 'class="latin" maxlength="30" placeholder="my-salon"') +
        (state.free_booking ? '<p class="muted">فعال‌سازی فعلاً رایگان است.</p>' : '<p class="muted">هزینهٔ فعال‌سازی سالن · ۴۹۰٬۰۰۰ تومان</p>'), state.free_booking ? 'ادامه' : 'ادامه به پرداخت'));
      break;
    case 'phone':
      modal('ورود یا ثبت‌نام با موبایل', form('code', mobileField(), 'دریافت کد تأیید'));
      break;
    case 'resend': {
      const control = dialog.querySelector('[data-action^="resend:"]');
      control.disabled = true;
      try {
        await requestCode(value);
      } finally {
        if (control.isConnected) control.disabled = false;
      }
      break;
    }
    case 'refresh': await refresh(); break;
    case 'book': beginBooking(...value.split(':')); break;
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
  const day = event.target.closest('[data-booking-date]');
  if (day) {
    const schedule = day.closest('.schedule');
    for (const control of schedule.querySelectorAll('[data-booking-date]')) {
      control.setAttribute('aria-pressed', String(control === day));
    }
    for (const group of schedule.querySelectorAll('[data-slot-date]')) {
      group.hidden = group.dataset.slotDate !== day.dataset.bookingDate;
    }
    return;
  }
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
    }).catch(error => toast(error.message, true));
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
      await requestCode(values.phone);
      return;
    }
    let result;
    if (action === 'payment') {
      result = await api(payment.action, payment.values);
      if (result.redirect) {
        location.assign(result.redirect);
        return;
      }
      if (payment.action === 'salon') section = 'team';
    } else {
      await api(action, values);
    }
    if (dialog.open) dialog.close();
    await refresh();
    toast(result?.ref ? `رزرو ثبت شد. کد پیگیری ${result.ref}` : 'عملیات انجام شد.');
  } catch (error) {
    const feedback = dialog.open && dialog.querySelector('.error');
    if (feedback) feedback.textContent = error.message;
    else toast(error.message, true);
  } finally {
    control.disabled = false;
  }
});

render();
refresh().then(() => {
  if (!state.receipt) return;
  const { status, ref } = state.receipt;
  if (status === 'complete') {
    toast(ref ? `رزرو ثبت شد. کد پیگیری ${ref}` : 'پرداخت تأیید شد.');
  } else {
    toast(status === 'review' ? 'پرداخت برای بررسی ثبت شد. با پشتیبانی تماس بگیرید.' : 'پرداخت هنوز تأیید نشده است.', true);
  }
  params.delete('order');
  history.replaceState(null, '', location.pathname + (params.size ? `?${params}` : ''));
}).catch(error => {
  loading = false;
  if (isPublic) {
    state.error = error.message;
    render();
  } else {
    render();
    console.error('Ariayi initialization failed:', error);
    toast(error.message || 'اتصال به سرور آریایی برقرار نشد.', true);
  }
});
