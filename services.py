import json
import os
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import Request, urlopen


PRODUCTION = bool(os.getenv('RENDER') or os.getenv('RENDER_EXTERNAL_URL') or os.getenv('PORT')
                  or os.getenv('ARYAYI_ENV') == 'production')
DEMO = not PRODUCTION and os.getenv('ARYAYI_ENV') == 'development'
ORIGIN = (os.getenv('ARYAYI_PUBLIC_URL') or os.getenv('RENDER_EXTERNAL_URL') or '').rstrip('/')


def fetch_json(url, payload=None):
    headers = {'Accept': 'application/json'}
    body = None
    if payload is not None:
        headers['Content-Type'] = 'application/json'
        body = json.dumps(payload).encode()
    try:
        with urlopen(Request(url, data=body, headers=headers), timeout=8) as response:
            return json.load(response)
    except (OSError, ValueError):
        raise ValueError('ارتباط با سرویس بیرونی برقرار نشد. دوباره تلاش کنید.') from None


def send_code(phone, code):
    # Reserved synthetic test numbers only; never disclose OTPs for real mobile numbers.
    if os.getenv('ARYAYI_TEST_SMS', '1') == '1' and phone.startswith('09000000') and len(phone) == 11:
        return {'code': code}
    key, template = os.getenv('KAVENEGAR_API_KEY'), os.getenv('KAVENEGAR_TEMPLATE')
    if not (key and template):
        if DEMO:
            return {'code': code}
        raise ValueError('برای آزمایش از شمارهٔ نمونه 09000000001 استفاده کنید؛ پیامک واقعی فعلاً فعال نیست.')
    query = urlencode(dict(receptor=phone, token=code, template=template, type='sms'))
    result = fetch_json(f'https://api.kavenegar.com/v1/{quote(key, safe="")}/verify/lookup.json?{query}')
    if result.get('return', {}).get('status') != 200:
        raise ValueError('ارسال پیامک انجام نشد. دوباره تلاش کنید.')
    return {}


def gateway(action, amount, **values):
    merchant = os.getenv('ZARINPAL_MERCHANT_ID')
    origin = urlsplit(ORIGIN)
    if not (merchant and origin.scheme == 'https' and origin.hostname) or any(
            (origin.path, origin.query, origin.fragment, origin.username, origin.password)):
        raise ValueError('درگاه پرداخت یا آدرس HTTPS سایت هنوز تنظیم نشده است.')
    response = fetch_json(f'https://api.zarinpal.com/pg/v4/payment/{action}.json',
                          dict(merchant_id=merchant, amount=amount * 10, **values))
    result = response.get('data')
    if not isinstance(result, dict):
        raise ValueError('درگاه پرداخت درخواست را تأیید نکرد.')
    return result
