import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch
from urllib.parse import parse_qs, urlencode, urlsplit

import server
import services


class SharedPanelTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        settings = patch.multiple(server, DATABASE=Path(directory.name) / 'data.json',
                                  DATABASE_URL=None, DEMO=True, PRODUCTION=False)
        settings.start()
        self.addCleanup(settings.stop)
        sms = patch.object(services, 'DEMO', True)
        sms.start()
        self.addCleanup(sms.stop)
        provider_env = patch.dict('os.environ', KAVENEGAR_API_KEY='', KAVENEGAR_TEMPLATE='',
                                  ZARINPAL_MERCHANT_ID='')
        provider_env.start()
        self.addCleanup(provider_env.stop)
        self.http = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        self.addCleanup(self.http.server_close)
        Thread(target=self.http.serve_forever, daemon=True).start()
        self.addCleanup(self.http.shutdown)

    def request(self, path, *, action=None, cookie='', method='GET', **values):
        with_connection = HTTPConnection('127.0.0.1', self.http.server_port, timeout=5)
        try:
            body = json.dumps(dict(action=action, **values)) if action else None
            with_connection.request('POST' if action else method, path, body,
                                    {'Cookie': cookie, 'Content-Type': 'application/json'})
            response = with_connection.getresponse()
            raw = response.read()
            if raw and response.getheader('Content-Type', '').startswith('application/json'):
                raw = json.loads(raw)
            return response.status, raw, dict(response.getheaders())
        finally:
            with_connection.close()

    def stylist(self):
        credentials = dict(username='Ali', password='example-test-password', first='Ali', last='Test',
                           address='Example', email='ali@example.test', phone='09120000000')
        api = '/api/stylist'
        self.assertEqual(self.request(api, action='register', **credentials)[0], 200)
        status, _, headers = self.request(api, action='login', username='ALI', password=credentials['password'])
        self.assertEqual(status, 200)
        auth = headers['Set-Cookie'].split(';')[0]
        self.assertEqual(self.request('/api/customer?stylist=ali')[1]['members'][0]['username'], 'ali')
        self.assertEqual(self.request(api, action='salon', cookie=auth, name='Test Salon', slug='test-salon')[0], 200)
        self.assertEqual(self.request(api, action='hours', cookie=auth, day='0', start='09:00', end='12:00')[0], 200)
        self.assertEqual(self.request(api, action='slot', cookie=auth, day='0', start='10:00', end='11:00',
                                      price=25000)[0], 200)
        return auth

    def customer(self, phone):
        api = '/api/customer'
        self.assertEqual(self.request(api, action='code', phone='123')[0], 400)
        status, payload, _ = self.request(api, action='code', phone=phone)
        self.assertEqual(status, 200)
        self.assertEqual(payload['retry_after'], 60)
        self.assertEqual(self.request(api, action='code', phone=phone)[0], 400)
        self.assertEqual(self.request(api, action='verify', phone=phone, code='000000')[0], 400)
        status, _, headers = self.request(api, action='verify', phone=phone, code=payload['code'])
        self.assertEqual(status, 200)
        self.assertIn('HttpOnly', headers['Set-Cookie'])
        self.assertEqual(self.request(api, action='verify', phone=phone, code=payload['code'])[0], 400)
        return headers['Set-Cookie'].split(';')[0]

    def test_booking_race_and_visibility(self):
        for path in ('/', '/PanelM/?stylist=ali', '/health'):
            status, body, headers = self.request(path, method='HEAD')
            self.assertEqual((status, body), (200, b''))
            self.assertGreater(int(headers['Content-Length']), 0)
        self.assertIn(b'data-customer-panel', self.request('/PanelM/')[1])
        stylist = self.stylist()
        first = self.customer('۰۹۱۲۰۰۰۰۰۰۱')
        second = self.customer('09120000002')
        link = '/api/customer?stylist=ali'
        self.assertEqual(self.request(link)[1]['members'][0]['slots'], [])
        member = self.request(link, cookie=first)[1]['members'][0]
        self.assertGreaterEqual(len(member['slots']), 3)
        self.assertEqual(member['hours']['0'], ['09:00', '12:00'])
        slot = member['slots'][0]
        values = dict(stylist='ali', id=slot['id'], date=slot['date'])

        def book(cookie):
            return self.request('/api/customer', action='book', cookie=cookie, **values)[0]

        with ThreadPoolExecutor(max_workers=2) as workers:
            outcomes = list(workers.map(book, (first, second)))
        self.assertCountEqual(outcomes, [200, 400])
        winner, loser = (first, second) if outcomes[0] == 200 else (second, first)
        records = self.request('/api/customer', cookie=winner)[1]['bookings']
        self.assertTrue(records[0]['ref'])
        self.assertEqual(self.request('/api/customer', cookie=loser)[1]['bookings'], [])
        self.assertTrue(self.request(link, cookie=loser)[1]['members'][0]['slots'][0]['booked'])
        self.assertEqual(self.request('/api/stylist', cookie=stylist)[1]['bookings'], records)

    def test_production_provider_gate_and_callback(self):
        self.stylist()
        customer = self.customer('09120000001')
        slot = self.request('/api/customer?stylist=ali', cookie=customer)[1]['members'][0]['slots'][0]
        values = dict(stylist='ali', id=slot['id'], date=slot['date'])
        with patch.object(server, 'DEMO', False), patch.object(services, 'DEMO', False):
            self.assertEqual(self.request('/api/customer', action='code', phone='09120000009')[0], 400)
            self.assertEqual(self.request('/api/customer', action='book', cookie=customer, paid=True, **values)[0], 400)
            self.assertEqual(self.request('/api/customer', cookie=customer)[1]['bookings'], [])
            with patch.object(server, 'gateway', side_effect=[
                dict(code=100, authority='A00000000001'), dict(code=100, ref_id=4321),
            ]) as gateway:
                status, payload, _ = self.request('/api/customer', action='book', cookie=customer, **values)
                self.assertEqual(status, 200)
                self.assertTrue(payload['redirect'].endswith('/A00000000001'))
                callback = gateway.call_args.kwargs['callback_url']
                self.assertEqual(gateway.call_args.args, ('request', 25000))
                order_id = parse_qs(urlsplit(callback).query)['order'][0]
                slot_state = self.request('/api/customer?stylist=ali', cookie=customer)[1]['members'][0]['slots'][0]
                self.assertTrue(slot_state['held'])
                base = '/payment/return?'
                fake = base + urlencode(dict(order=order_id, Authority='not-the-authority', Status='OK'))
                self.assertEqual(self.request(fake)[0], 303)
                self.assertEqual(gateway.call_count, 1)
                verify = base + urlencode(dict(order=order_id, Authority='A00000000001', Status='OK'))
                self.assertEqual(self.request(verify)[0], 303)
                self.assertEqual(self.request(verify)[0], 303)
                self.assertEqual(gateway.call_count, 2)
                self.assertEqual(gateway.call_args.args, ('verify', 25000))
                data = self.request(f'/api/customer?order={order_id}', cookie=customer)[1]
                self.assertEqual(data['receipt']['ref'], data['bookings'][0]['ref'])
                self.assertEqual(len(data['bookings']), 1)
                self.assertIsNone(self.request(f'/api/customer?order={order_id}')[1]['receipt'])


class ProviderRequestTests(unittest.TestCase):
    def test_real_sms_response_never_contains_code(self):
        with patch.dict('os.environ', KAVENEGAR_API_KEY='test-key', KAVENEGAR_TEMPLATE='test-template'):
            with patch.object(services, 'fetch_json', return_value={'return': {'status': 200}}) as send:
                self.assertEqual(services.send_code('09120000000', '123456'), {})
                url = urlsplit(send.call_args.args[0])
                self.assertEqual(url.hostname, 'api.kavenegar.com')
                self.assertEqual(parse_qs(url.query)['token'], ['123456'])

    def test_gateway_amount_is_converted_server_side(self):
        with patch.dict('os.environ', ZARINPAL_MERCHANT_ID='test-merchant'):
            with patch.object(services, 'ORIGIN', 'https://ariayi.example.test'):
                with patch.object(services, 'fetch_json', return_value={'data': {'code': 100}}) as request:
                    self.assertEqual(services.gateway('verify', 25000, authority='test-authority'), {'code': 100})
                    self.assertEqual(request.call_args.args[1]['amount'], 250000)


if __name__ == '__main__':
    unittest.main()
