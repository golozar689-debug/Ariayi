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
