import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import time
from datetime import datetime, timedelta, timezone
from http.cookies import SimpleCookie
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import RLock
from urllib.parse import parse_qs, urlencode, urlsplit

from services import DEMO, ORIGIN, PRODUCTION, gateway, send_code


ROOT = Path(__file__).resolve().parent
DATABASE = ROOT / 'aryayi-data.json'
DATABASE_URL = os.getenv('DATABASE_URL')
# Temporary free mode; set ARYAYI_FREE_BOOKING=0 to restore gateway payments.
FREE_BOOKING = os.getenv('ARYAYI_FREE_BOOKING', '1') == '1'
TEHRAN = timezone(timedelta(hours=3, minutes=30))
MOBILE = r'09[0-9]{9}'
SALON_SLUG = r'[a-z0-9][a-z0-9_-]{2,29}'
write_lock = RLock()
API_PATHS = ('/api', '/api/stylist', '/api/customer')
OTP_SECRET = (os.getenv('ARYAYI_SECRET') or secrets.token_hex(32)).encode()


def load():
    if DATABASE.exists():
        return json.loads(DATABASE.read_text(encoding='utf-8'))
    return dict(users={}, salons={}, bookings=[])


def save(data):
    temporary = DATABASE.with_suffix('.tmp')
    temporary.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
    temporary.replace(DATABASE)


def connect():
    import psycopg
    return psycopg.connect(DATABASE_URL, connect_timeout=5)


def initialize_database():
    if not DATABASE_URL:
        if PRODUCTION:
            raise RuntimeError('DATABASE_URL is required in production.')
        return
    with connect() as db:
        db.execute('CREATE TABLE IF NOT EXISTS ariayi_state (id integer PRIMARY KEY, payload jsonb NOT NULL)')
        db.execute('INSERT INTO ariayi_state VALUES (1, %s::jsonb) ON CONFLICT DO NOTHING',
                   (json.dumps(dict(users={}, salons={}, bookings=[])),))


def import_local_data():
    if not DATABASE_URL or not DATABASE.is_file():
        raise RuntimeError('Import requires DATABASE_URL and a local aryayi-data.json file.')
    source = load()
    with store(write=True) as data:
        if any(data.get(key) for key in ('users', 'salons', 'bookings', 'customers', 'payments')):
            raise RuntimeError('The destination already contains application data.')
        for key in ('users', 'salons', 'bookings', 'customers'):
            if key in source:
                data[key] = source[key]


@contextmanager
def store(write=False):
    if DATABASE_URL:
        with connect() as db:
            sql = 'SELECT payload FROM ariayi_state WHERE id = 1'
            data = db.execute(sql + (' FOR UPDATE' if write else '')).fetchone()[0]
            yield data
            if write:
                db.execute('UPDATE ariayi_state SET payload = %s::jsonb WHERE id = 1', (json.dumps(data),))
    else:
        with write_lock:
            data = load()
            yield data
            if write:
                save(data)


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def prune(records, now):
    for key in [key for key, record in records.items() if record['expires'] <= now]:
        del records[key]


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


def customer_slots(slots, now):
    until = now.date() + timedelta(days=28)
    for slot in slots:
        item = occurrence(slot, now)
        if not item:
            continue
        yield item
        if 'day' in slot and 'date' not in slot:
            date = datetime.fromisoformat(item['date']).date() + timedelta(days=7)
            while date < until:
                yield dict(item, date=date.isoformat())
                date += timedelta(days=7)


def is_booked(slot, bookings):
    return any(b['id'] == slot['id'] and b['date'] == slot['date'] for b in bookings)


def active_orders(data):
    now = time.time()
    return [order for order in data.get('payments', {}).values()
            if order['status'] == 'pending' and order['expires'] > now]


def payment_available(order, data):
    kind, item = order['kind'], order['item']
    if kind == 'book':
        member = data['users'].get(item['stylist'])
        return (member and any(slot['id'] == item['id'] for slot in member['slots'])
                and in_future(item['date'], item['start']) and not is_booked(item, data['bookings']))
    if kind == 'salon':
        return item['slug'] not in data['salons'] and not data['users'][item['owner']]['salon']
    return item['username'] not in data['users']


def finish_payment(order, data):
    kind, item = order['kind'], order['item']
    if kind == 'book':
        data['bookings'].append(item)
    elif kind == 'salon':
        data['salons'][item['slug']] = item
        data['users'][item['owner']]['salon'] = item['slug']
    else:
        data['users'][item['username']] = item
    order['status'] = 'complete'


def overlaps_payment(order, other):
    if order is other or other['kind'] != order['kind']:
        return False
    if order['kind'] == 'salon':
        return any(value == previous for value, previous in zip(order['key'], other['key']))
    return tuple(order['key']) == tuple(other['key'])


def start_payment(kind, item, amount, identity, data):
    keys = {'book': (item.get('id'), item.get('date')),
            'salon': (item.get('slug'), item.get('owner')), 'member': (item.get('username'),)}
    order = dict(kind=kind, item=item, amount=amount, identity=identity, key=keys[kind], status='pending')
    for other in active_orders(data):
        if overlaps_payment(order, other):
            if other['identity'] == identity and tuple(other['key']) == order['key']:
                return {'redirect': payment_url(other['authority'])}, None
            raise ValueError('برای این مورد یک پرداخت در جریان است.')
    require(payment_available(order, data), 'این مورد دیگر قابل ثبت نیست.')
    if FREE_BOOKING or not amount or (DEMO and not os.getenv('ZARINPAL_MERCHANT_ID')):
        if FREE_BOOKING and kind == 'book':
            item['payment_status'] = 'not_collected'
            item['paid_amount'] = 0
        finish_payment(order, data)
        return {'ref': item.get('ref')}, None
    payment_id = secrets.token_urlsafe(24)
    result = gateway('request', amount, callback_url=f'{ORIGIN}/payment/return?order={payment_id}',
                     description={'book': 'رزرو نوبت آریایی', 'salon': 'فعال‌سازی سالن آریایی',
                                  'member': 'افزودن آرایشگر آریایی'}[kind])
    authority = result.get('authority', '')
    require(result.get('code') == 100 and re.fullmatch(r'[A-Za-z0-9]{10,80}', authority),
            'درگاه پرداخت درخواست را تأیید نکرد.')
    order.update(authority=authority, expires=time.time() + 900)
    data.setdefault('payments', {})[payment_id] = order
    return {'redirect': payment_url(authority)}, None


def payment_url(authority):
    return f'https://www.zarinpal.com/pg/StartPay/{authority}'


class Handler(BaseHTTPRequestHandler):
    timeout = 20

    def log_request(self, code='-', size='-'):
        self.log_message('%s %s %s', self.command, urlsplit(self.path).path, code)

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
        record = self.data.get('sessions', {}).get(token_hash(cookie.value)) if cookie else None
        if record and record['role'] == role and record['expires'] > time.time():
            return record['identity']

    def new_session(self, role, identity):
        sessions = self.data.setdefault('sessions', {})
        prune(sessions, time.time())
        old = SimpleCookie(self.headers.get('Cookie', '')).get(role)
        if old:
            sessions.pop(token_hash(old.value), None)
        token = secrets.token_urlsafe(32)
        lifetime = 7 * 86400
        sessions[token_hash(token)] = dict(role=role, identity=identity, expires=time.time() + lifetime)
        return self.session_cookie(role, token, lifetime)

    def session_cookie(self, role, value, lifetime):
        secure = '; Secure' if PRODUCTION else ''
        return f'{role}={value}; Max-Age={lifetime}; Path=/; HttpOnly; SameSite=Lax{secure}'

    def do_HEAD(self):
        self.do_GET()

    def payment_return(self, query):
        with store(write=True) as data:
            payment_id = query.get('order', [''])[0]
            order = data.get('payments', {}).get(payment_id)
            if not order:
                self.reply({'error': 'پرداخت پیدا نشد.'}, 404)
                return
            if (order['status'] == 'pending' and query.get('Status') == ['OK']
                    and query.get('Authority') == [order['authority']]):
                try:
                    check = gateway('verify', order['amount'], authority=order['authority'])
                except ValueError as error:
                    self.reply({'error': str(error)}, 503)
                    return
                if check.get('code') in (100, 101):
                    order['gateway_ref'] = check.get('ref_id')
                    if payment_available(order, data) and not any(
                            overlaps_payment(order, other) for other in active_orders(data)):
                        finish_payment(order, data)
                    else:
                        order['status'] = 'review'
            params = {'order': payment_id}
            target = '/'
            if order['kind'] == 'book':
                target = '/PanelM/'
                params['stylist'] = order['item']['stylist']
        self.send_response(303)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Location', f'{target}?{urlencode(params)}')
        self.end_headers()

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == '/health':
            try:
                with store():
                    self.reply({'ok': True})
            except Exception:
                self.reply({'ok': False}, 503)
            return
        if url.path == '/payment/return':
            if self.command == 'HEAD':
                self.send_error(405)
            else:
                self.payment_return(parse_qs(url.query))
            return
        if url.path in API_PATHS:
            query = parse_qs(url.query, keep_blank_values=True)
            if url.path == '/api/stylist':
                query = {key: value for key, value in query.items() if key == 'order'}
            elif url.path == '/api/customer':
                query['customer'] = ['']
            try:
                with store() as self.data:
                    self.reply(self.read_api(query))
            except ValueError as error:
                self.reply({'error': str(error)}, 400)
            return
        assets = {'/': ('index.html', 'text/html'), '/index.html': ('index.html', 'text/html'),
                  '/PanelM': ('PanelM/index.html', 'text/html'),
                  '/PanelM/': ('PanelM/index.html', 'text/html'),
                  '/PanelM/index.html': ('PanelM/index.html', 'text/html'),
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
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'same-origin')
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(content)

    def read_api(self, query):
        data = self.data
        username = self.session('stylist')
        phone = self.session('customer')
        order = data.get('payments', {}).get(query.get('order', [''])[0])
        receipt = None
        if order and order['identity'] == (phone if order['kind'] == 'book' else username):
            receipt = dict(status=order['status'], ref=order['item'].get('ref'))
        if 'salon' in query or 'stylist' in query:
            stylist = query.get('stylist', [''])[0]
            user = data['users'].get(stylist)
            salon_id = user['salon'] if user else query.get('salon', [''])[0]
            salon = data['salons'].get(salon_id)
            require(user if 'stylist' in query else salon, 'این لینک رزرو پیدا نشد.')
            members = [public_user(member) for member in data['users'].values()
                       if member['salon'] == salon_id and (not stylist or member['username'] == stylist)]
            now = datetime.now(TEHRAN)
            held = {(order['item']['id'], order['item']['date']): order['identity']
                    for order in active_orders(data) if order['kind'] == 'book'}
            for member in members:
                member['slots'] = [dict(item, booked=is_booked(item, data['bookings']),
                                        held=(item['id'], item['date']) in held,
                                        resume=held.get((item['id'], item['date'])) == phone)
                                   for item in customer_slots(member['slots'], now)] if phone else []
            bookings = [b for b in data['bookings'] if phone and b['phone'] == phone and b['salon'] == salon_id]
            return dict(salon=salon['name'] if salon else None, members=members, today=now.date().isoformat(),
                        phone=phone, bookings=bookings, receipt=receipt,
                        free_booking=FREE_BOOKING, demo=DEMO and not os.getenv('ZARINPAL_MERCHANT_ID'))
        if 'customer' in query:
            bookings = [b for b in data['bookings'] if phone and b['phone'] == phone]
            return dict(phone=phone, bookings=bookings, receipt=receipt, free_booking=FREE_BOOKING)
        user = data['users'].get(username)
        if not user:
            return dict(user=None, free_booking=FREE_BOOKING)
        salon = data['salons'].get(user['salon'])
        owner = bool(salon and salon['owner'] == username)
        members = [public_user(member) for member in data['users'].values()
                   if salon and member['salon'] == user['salon']]
        bookings = [b for b in data['bookings'] if b['stylist'] == username
                    or (owner and b['salon'] == user['salon'])]
        return dict(user=public_user(user), salon=salon, owner=owner, members=members, bookings=bookings, receipt=receipt,
                    free_booking=FREE_BOOKING, demo=DEMO and not os.getenv('ZARINPAL_MERCHANT_ID'))

    def do_POST(self):
        if self.path not in API_PATHS:
            self.send_error(404)
            return
        try:
            length = int(self.headers.get('Content-Length', 0))
            require(0 < length <= 16000 and self.headers.get_content_type() == 'application/json', 'درخواست معتبر نیست.')
            payload = json.loads(self.rfile.read(length))
            require(isinstance(payload, dict), 'درخواست معتبر نیست.')
            if self.path != '/api':
                customer_action = payload.get('action') in ('code', 'verify', 'book', 'customerLogout')
                require(customer_action == (self.path == '/api/customer'), 'عملیات برای این پنل در دسترس نیست.')
            with store(write=True) as self.data:
                try:
                    result, cookie = self.write_api(payload)
                    error = None
                except ValueError as exc:
                    error = exc
            if error:
                raise error
            self.reply(result, cookie=cookie)
        except (ValueError, TypeError, KeyError) as error:
            self.reply({'error': str(error) if isinstance(error, ValueError) and type(error) is ValueError
                        else 'اطلاعات درخواست معتبر نیست.'}, 400)

    def write_api(self, p):
        data = self.data
        action = p.get('action')
        username = self.session('stylist')
        user = data['users'].get(username)
        phone = str(p.get('phone', ''))
        if action == 'register':
            name = str(p.get('username', '')).strip().lower()
            require(not any(order['kind'] == 'member' and order['item']['username'] == name
                            for order in active_orders(data)), 'این نام کاربری در حال ثبت است.')
            name = register(p, data)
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
                data.get('sessions', {}).pop(token_hash(cookie.value), None)
            return {}, self.session_cookie(role, '', 0)
        if action in ('code', 'verify'):
            phone = phone.strip().translate(str.maketrans('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789'))
            require(re.fullmatch(MOBILE, phone), 'شمارهٔ موبایل معتبر وارد کنید.')
            now = time.time()
            codes = data.setdefault('codes', {})
            prune(codes, now)
            if action == 'code':
                previous = codes.get(phone)
                require(not previous or previous['retry'] <= now, 'برای ارسال مجدد کمی صبر کنید.')
                limits = data.setdefault('sms_limits', {})
                prune(limits, now)
                # Render appends the connecting address to the forwarded chain.
                forwarded = self.headers.get('X-Forwarded-For', '') if os.getenv('RENDER') else ''
                address = forwarded.rsplit(',', 1)[-1].strip() or self.client_address[0]
                quotas = [(f'phone:{phone}', 5), (f'address:{address}', 20)]
                for key, limit in quotas:
                    counter = limits.setdefault(key, dict(count=0, expires=now + 3600))
                    require(counter['count'] < limit, 'درخواست‌های زیادی ثبت شده است. کمی بعد دوباره تلاش کنید.')
                for key, _ in quotas:
                    limits[key]['count'] += 1
                code = f'{secrets.randbelow(900000) + 100000}'
                proof = hmac.new(OTP_SECRET, f'{phone}:{code}'.encode(), 'sha256').hexdigest()
                result = send_code(phone, code)
                codes[phone] = dict(proof=proof, expires=now + 180, retry=now + 60, attempts=5)
                return dict(result, retry_after=60), None
            record = codes.get(phone)
            require(record and record['attempts'] > 0, 'کد منقضی شده است. کد تازه بگیرید.')
            record['attempts'] -= 1
            code = str(p.get('code', ''))
            proof = hmac.new(OTP_SECRET, f'{phone}:{code}'.encode(), 'sha256').hexdigest()
            require(hmac.compare_digest(record['proof'], proof), 'کد تأیید اشتباه است.')
            customers = data.setdefault('customers', {})
            customers.setdefault(phone, {})
            del codes[phone]
            return {}, self.new_session('customer', phone)
        if action == 'book':
            phone = self.session('customer')
            require(phone, 'ابتدا شمارهٔ موبایل را تایید کنید.')
            member = data['users'].get(p['stylist'])
            require(member and member['salon'] in data['salons'], 'آرایشگر یا سالن پیدا نشد.')
            now = datetime.now(TEHRAN)
            slot = next((item for item in customer_slots(member['slots'], now)
                         if item['id'] == p['id'] and item['date'] == p.get('date')), None)
            require(slot, 'این نوبت دیگر قابل رزرو نیست. صفحه را تازه کنید.')
            booking = dict(slot, phone=phone, salon=member['salon'], stylist=member['username'],
                           name=f"{member['first']} {member['last']}", ref=secrets.token_hex(5).upper(),
                           booked_on=now.date().isoformat())
            return start_payment('book', booking, slot['price'], phone, data)
        require(user, 'ابتدا وارد حساب آرایشگر شوید.')
        if action == 'salon':
            name, slug = str(p['name']).strip(), str(p['slug']).strip().lower()
            require(not user['salon'], 'این حساب به یک سالن متصل است.')
            require(name and len(name) <= 80 and re.fullmatch(SALON_SLUG, slug), 'نام سالن و شناسهٔ انگلیسی معتبر وارد کنید.')
            require(slug not in data['salons'], 'این شناسهٔ سالن قبلاً ثبت شده است.')
            return start_payment('salon', dict(name=name, slug=slug, owner=username), 490_000, username, data)
        elif action == 'member':
            salon = data['salons'].get(user['salon'])
            require(salon and salon['owner'] == username, 'افزودن آرایشگر در اختیار مدیر سالن است.')
            prepared = {'users': dict(data['users'])}
            name = register(p, prepared, user['salon'])
            return start_payment('member', prepared['users'][name], 99_000, username, data)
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
            held = [order['item'] for order in active_orders(data) if order['kind'] == 'book']
            require(not any(b['id'] == p['id'] and in_future(b['date'], b['start'], now)
                            for b in data['bookings'] + held),
                    'این بازه هنوز رزرو فعال دارد.')
            user['slots'] = [slot for slot in user['slots'] if slot['id'] != p['id']]
        else:
            raise ValueError('عملیات پیدا نشد.')
        return {}, None


if __name__ == '__main__':
    initialize_database()
    if sys.argv[1:] == ['--import-json']:
        import_local_data()
        print('Local data imported into PostgreSQL.')
        sys.exit(0)
    port = int(os.environ.get('PORT') or os.environ.get('ARYAYI_PORT', '8000'))
    host = '0.0.0.0' if PRODUCTION else os.environ.get('ARYAYI_HOST', '127.0.0.1')
    print(f'Aryayi 1.0.0 — http://{host}:{port}', flush=True)
    ThreadingHTTPServer((host, port), Handler).serve_forever()
