import os, json, sqlite3, secrets, hashlib, hmac, time
from flask import Flask, request, jsonify, abort, send_from_directory

app = Flask(__name__, static_folder=None)
app.config['MAX_CONTENT_LENGTH'] = 2 * 1024 * 1024
TOKEN = os.environ['TELEGRAM_BOT_TOKEN']
OWNER = os.environ['TELEGRAM_OWNER_ID']
DB = os.environ.get('TRACKER_DB', 'tracker.sqlite3')
ORIGIN = os.environ['TRACKER_ORIGIN'].rstrip('/')
def connect():
    c = sqlite3.connect(DB, timeout=10)
    c.execute('CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires INTEGER)')
    c.execute('CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, revision INTEGER, data TEXT)')
    return c
def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()
def authorized(c):
    token = request.cookies.get('tracker_session', '')
    if not token or not c.execute('SELECT 1 FROM sessions WHERE token=? AND expires>?', (digest(token), int(time.time()))).fetchone():
        abort(401)
@app.before_request
def protect():
    if request.method in ('POST','PUT','DELETE') and request.headers.get('Origin') != ORIGIN:
        abort(403)
@app.after_request
def headers(r):
    if request.path.startswith('/api/'):
        r.headers['Cache-Control'] = 'no-store'
    r.headers['X-Content-Type-Options'] = 'nosniff'
    return r
@app.get('/')
def index():
    return send_from_directory(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'index.html')
@app.post('/api/login')
def login():
    d = request.get_json()
    if not isinstance(d, dict): abort(400)
    signature = d.pop('hash', '')
    try:
        age = int(time.time()) - int(d['auth_date'])
        if not 0 <= age <= 300 or str(d['id']) != OWNER: abort(403)
    except (KeyError, ValueError, TypeError): abort(400)
    check = '\n'.join(f'{k}={v}' for k,v in sorted(d.items()))
    expected = hmac.new(hashlib.sha256(TOKEN.encode()).digest(), check.encode(), hashlib.sha256).hexdigest()
    if not isinstance(signature,str) or not hmac.compare_digest(expected,signature): abort(403)
    token = secrets.token_urlsafe(32)
    with connect() as c:
        c.execute('DELETE FROM sessions WHERE expires<=?', (int(time.time()),))
        c.execute('INSERT INTO sessions VALUES (?,?)',(digest(token),int(time.time())+2592000))
    r = jsonify(ok=True)
    r.set_cookie('tracker_session',token,max_age=2592000,secure=True,httponly=True,samesite='Strict')
    return r
@app.post('/api/logout')
def logout():
    with connect() as c:
        c.execute('DELETE FROM sessions WHERE token=?',(digest(request.cookies.get('tracker_session','')),))
    r=jsonify(ok=True)
    r.delete_cookie('tracker_session',secure=True,httponly=True,samesite='Strict')
    return r
@app.get('/api/state')
def read():
    with connect() as c:
        authorized(c)
        row=c.execute('SELECT revision,data FROM state WHERE id=1').fetchone()
    return jsonify(revision=row[0] if row else 0,data=json.loads(row[1]) if row else None)
@app.put('/api/state')
def write():
    d=request.get_json()
    if not isinstance(d,dict) or type(d.get('revision')) is not int or not isinstance(d.get('data'),dict): abort(400)
    with connect() as c:
        authorized(c)
        c.execute('BEGIN IMMEDIATE')
        row=c.execute('SELECT revision FROM state WHERE id=1').fetchone()
        rev=row[0] if row else 0
        if rev != d['revision']: return jsonify(error='conflict',revision=rev),409
        c.execute('INSERT INTO state VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data',(rev+1,json.dumps(d['data'],ensure_ascii=False)))
    return jsonify(revision=rev+1)
