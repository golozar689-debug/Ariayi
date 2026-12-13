import hashlib
import hmac
import json
import re
import secrets
import time
from datetime import datetime, timedelta, timezone
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit


ROOT = Path(__file__).resolve().parent
DATABASE = ROOT / 'aryayi-data.json'
TEHRAN = timezone(timedelta(hours=3, minutes=30))
MOBILE = r'09[0-9]{9}'
SALON_SLUG = r'[a-z0-9][a-z0-9_-]{2,29}'
sessions = {}
codes = {}


def load():
    if DATABASE.exists():
        return json.loads(DATABASE.read_text(encoding='utf-8'))
    return dict(users={}, salons={}, bookings=[])


def save(data):
    temporary = DATABASE.with_suffix('.tmp')
    temporary.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
    temporary.replace(DATABASE)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(password, salt):
    return hashlib.pbkdf2_hmac('sha256', password.encode(), bytes.fromhex(salt), 600_000).hex()


def register(payload, data, salon=None):
    fields = ['username', 'first', 'last', 'password', 'address', 'email', 'phone']
    user = {field: str(payload.get(field, '')).strip() for field in fields}
    user['username'] = user['username'].lower()
    require(all(user.values()) and all(len(value) <= 300 for value in user.values()), 'همهٔ فیلدها را کامل کنید.')
    require(re.fullmatch(MOBILE, user['phone']), 'شمارهٔ موبایل را با ۰۹ و ۱۱ رقم وارد کنید.')
    require(re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', user['email']), 'ایمیل معتبر وارد کنید.')
    require(len(user['password']) >= 8, 'رمز عبور باید دست‌کم ۸ نویسه باشد.')
    name = user['username']
    require(name not in data['users'], 'این نام کاربری قبلاً ثبت شده است.')
    salt = secrets.token_hex(16)
    user.update(hash=digest(user.pop('password'), salt), salt=salt, salon=salon, hours={}, slots=[])
    data['users'][name] = user
    return name


def public_user(user):
    return {key: user[key] for key in ('username', 'first', 'last', 'hours', 'slots')}


def minute(value):
    require(re.fullmatch(r'(?:[01][0-9]|2[0-3]):[0-5][0-9]', value), 'ساعت معتبر وارد کنید.')
    hour, minutes = map(int, value.split(':'))
    return hour * 60 + minutes


def in_future(date, start, now=None):
    return datetime.fromisoformat(f'{date}T{start}').replace(tzinfo=TEHRAN) > (now or datetime.now(TEHRAN))


def slot_day(slot):
    if 'day' in slot:
        return slot['day']
    return str(datetime.fromisoformat(slot['date']).weekday())


def occurrence(slot, now):
    if 'date' in slot:
        return slot if in_future(slot['date'], slot['start'], now) else None
    date = now.date() + timedelta(days=(int(slot['day']) - now.weekday()) % 7)
    if not in_future(date.isoformat(), slot['start'], now):
        date += timedelta(days=7)
    return dict(slot, date=date.isoformat())


def is_booked(slot, bookings):
    return any(b['id'] == slot['id'] and b['date'] == slot['date'] for b in bookings)


class Handler(BaseHTTPRequestHandler):
    def reply(self, body, status=200, cookie=None):
        content = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        if cookie:
            self.send_header('Set-Cookie', cookie)
        self.send_header('Content-Length', str(len(content)))
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(content)

    def session(self, role):
        cookie = SimpleCookie(self.headers.get('Cookie', '')).get(role)
        return sessions.get((role, cookie.value)) if cookie else None

    def new_session(self, role, identity):
        token = secrets.token_urlsafe(32)
        sessions[role, token] = identity
        return f'{role}={token}; Path=/; HttpOnly; SameSite=Strict'

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == '/api':
            try:
                self.reply(self.read_api(parse_qs(url.query, keep_blank_values=True)))
            except ValueError as error:
                self.reply({'error': str(error)}, 400)
            return
        assets = {'/': ('index.html', 'text/html'), '/index.html': ('index.html', 'text/html'),
                  '/style.css': ('style.css', 'text/css'), '/app.js': ('app.js', 'text/javascript'),
                  '/favicon.svg': ('favicon.svg', 'image/svg+xml'),
                  '/Vazir-Regular.woff2': ('Vazir-Regular.woff2', 'font/woff2'),
                  '/Vazir-Bold.woff2': ('Vazir-Bold.woff2', 'font/woff2')}
        if url.path not in assets:
            self.send_error(404)
            return
        filename, mime = assets[url.path]
        content = (ROOT / filename).read_bytes()
        self.send_response(200)
        self.send_header('Content-Type', mime + '; charset=utf-8' if mime.startswith('text/') else mime)
        self.send_header('Content-Length', str(len(content)))
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(content)

    def read_api(self, query):
        data = load()
        username = self.session('stylist')
        phone = self.session('customer')
        if 'salon' in query or 'stylist' in query:
            stylist = query.get('stylist', [''])[0]
            user = data['users'].get(stylist)
            salon_id = user['salon'] if user else query.get('salon', [''])[0]
            salon = data['salons'].get(salon_id)
            require(salon and ('stylist' not in query or user), 'این لینک رزرو پیدا نشد.')
            members = [public_user(member) for member in data['users'].values()
                       if member['salon'] == salon_id and (not stylist or member['username'] == stylist)]
            now = datetime.now(TEHRAN)
            for member in members:
                member.pop('hours')
                member['slots'] = [item for slot in member['slots'] if (item := occurrence(slot, now))
                                   and not is_booked(item, data['bookings'])]
            bookings = [b for b in data['bookings'] if phone and b['phone'] == phone and b['salon'] == salon_id]
            return dict(salon=salon['name'], members=members, phone=phone, bookings=bookings)
        user = data['users'].get(username)
        if not user:
            return dict(user=None)
        salon = data['salons'].get(user['salon'])
        owner = bool(salon and salon['owner'] == username)
        members = [public_user(member) for member in data['users'].values()
                   if salon and member['salon'] == user['salon']]
        bookings = [b for b in data['bookings'] if b['stylist'] == username
                    or (owner and b['salon'] == user['salon'])]
        return dict(user=public_user(user), salon=salon, owner=owner, members=members, bookings=bookings)

    def do_POST(self):
        if self.path != '/api':
            self.send_error(404)
            return
        try:
            length = int(self.headers.get('Content-Length', 0))
            require(0 < length <= 16000 and self.headers.get_content_type() == 'application/json', 'درخواست معتبر نیست.')
            payload = json.loads(self.rfile.read(length))
            require(isinstance(payload, dict), 'درخواست معتبر نیست.')
            result, cookie = self.write_api(payload)
            self.reply(result, cookie=cookie)
        except (ValueError, TypeError, KeyError) as error:
            self.reply({'error': str(error) if isinstance(error, ValueError) and type(error) is ValueError
                        else 'اطلاعات درخواست معتبر نیست.'}, 400)

    def write_api(self, p):
        data = load()
        action = p.get('action')
        username = self.session('stylist')
        user = data['users'].get(username)
        phone = str(p.get('phone', ''))
        if action == 'register':
            name = register(p, data)
            save(data)
            return {}, self.new_session('stylist', name)
        if action == 'login':
            name = str(p.get('username', '')).strip().lower()
            candidate = data['users'].get(name)
            require(candidate and hmac.compare_digest(candidate['hash'], digest(str(p.get('password', '')), candidate['salt'])),
                    'نام کاربری یا رمز عبور درست نیست.')
            return {}, self.new_session('stylist', name)
        if action in ('logout', 'customerLogout'):
            role = 'stylist' if action == 'logout' else 'customer'
            cookie = SimpleCookie(self.headers.get('Cookie', '')).get(role)
            if cookie:
                sessions.pop((role, cookie.value), None)
            return {}, f'{role}=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict'
        if action in ('code', 'verify'):
            require(re.fullmatch(MOBILE, phone), 'شمارهٔ موبایل معتبر وارد کنید.')
            if action == 'code':
                code = f'{secrets.randbelow(900000) + 100000}'
                codes[phone] = code, time.monotonic() + 180
                return {'code': code}, None
            code, expires = codes.get(phone, ('', 0))
            require(expires > time.monotonic() and code == p.get('code'), 'کد تایید اشتباه یا منقضی شده است.')
            del codes[phone]
            return {}, self.new_session('customer', phone)
        if action == 'book':
            phone = self.session('customer')
            require(phone, 'ابتدا شمارهٔ موبایل را تایید کنید.')
            require(p.get('paid') is True, 'پرداخت آزمایشی تایید نشده است.')
            member = data['users'].get(p['stylist'])
            slot = next((slot for slot in member['slots'] if slot['id'] == p['id']), None) if member else None
            now = datetime.now(TEHRAN)
            slot = occurrence(slot, now) if slot else None
            require(slot and slot['date'] == p.get('date') and not is_booked(slot, data['bookings']),
                    'این نوبت دیگر قابل رزرو نیست. صفحه را تازه کنید.')
            data['bookings'].append(dict(slot, phone=phone, salon=member['salon'], stylist=member['username'],
                                         name=f"{member['first']} {member['last']}", ref=secrets.token_hex(5).upper(),
                                         booked_on=now.date().isoformat()))
            save(data)
            return {}, None
        require(user, 'ابتدا وارد حساب آرایشگر شوید.')
        if action == 'salon':
            name, slug = str(p['name']).strip(), str(p['slug']).strip().lower()
            require(not user['salon'], 'این حساب به یک سالن متصل است.')
            require(name and len(name) <= 80 and re.fullmatch(SALON_SLUG, slug), 'نام سالن و شناسهٔ انگلیسی معتبر وارد کنید.')
            require(slug not in data['salons'], 'این شناسهٔ سالن قبلاً ثبت شده است.')
            require(p.get('paid') is True, 'پرداخت آزمایشی تایید نشده است.')
            data['salons'][slug] = dict(name=name, slug=slug, owner=username)
            user['salon'] = slug
        elif action == 'member':
            salon = data['salons'].get(user['salon'])
            require(salon and salon['owner'] == username, 'افزودن آرایشگر در اختیار مدیر سالن است.')
            require(p.get('paid') is True, 'پرداخت آزمایشی تایید نشده است.')
            register(p, data, user['salon'])
        elif action == 'hours':
            require(user['salon'], 'ابتدا سالن را فعال کنید.')
            day, start, end = p['day'], p['start'], p['end']
            require(day in tuple('0123456') and minute(start) < minute(end), 'بازهٔ کاری معتبر وارد کنید.')
            now = datetime.now(TEHRAN)
            require(all(slot_day(slot) != day or not occurrence(slot, now)
                        or start <= slot['start'] < slot['end'] <= end for slot in user['slots']),
                    'ابتدا نوبت‌های آیندهٔ خارج از بازه را بررسی کنید.')
            user['hours'][day] = [start, end]
        elif action == 'slot':
            require(user['salon'], 'ابتدا سالن را فعال کنید.')
            day, start, end = p['day'], p['start'], p['end']
            require(day in tuple('0123456'), 'روز هفته را انتخاب کنید.')
            require(re.fullmatch(r'[0-9]{1,9}', str(p['price'])), 'مبلغ نوبت معتبر نیست.')
            price = int(p['price'])
            require(minute(start) < minute(end), 'زمان پایان باید بعد از شروع باشد.')
            hours = user['hours'].get(day)
            require(hours and hours[0] <= start < end <= hours[1], 'نوبت باید داخل بازهٔ کاری آن روز باشد.')
            require(0 <= price <= 100_000_000, 'مبلغ نوبت معتبر نیست.')
            now = datetime.now(TEHRAN)
            require(not any(slot_day(s) == day and s['start'] < end and start < s['end'] and occurrence(s, now)
                            for s in user['slots']),
                    'این زمان با نوبت دیگری تداخل دارد.')
            user['slots'].append(dict(id=secrets.token_hex(12), day=day, start=start, end=end, price=price))
        elif action == 'removeSlot':
            now = datetime.now(TEHRAN)
            require(not any(b['id'] == p['id'] and in_future(b['date'], b['start'], now) for b in data['bookings']),
                    'این بازه هنوز رزرو فعال دارد.')
            user['slots'] = [slot for slot in user['slots'] if slot['id'] != p['id']]
        else:
            raise ValueError('عملیات پیدا نشد.')
        save(data)
        return {}, None


if __name__ == '__main__':
    import os
    port = int(os.environ.get('PORT', os.environ.get('ARYAYI_PORT', '8000')))
    host = os.environ.get('ARYAYI_HOST', '0.0.0.0' if 'PORT' in os.environ else '127.0.0.1')
    print(f'Aryayi 1.0.0 — http://{host}:{port}', flush=True)
    HTTPServer((host, port), Handler).serve_forever()
