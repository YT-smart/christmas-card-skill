#!/usr/bin/env python3
"""本机预览圣诞贺卡，并接收网页里的“保存到贺卡”。

用法：
    python3 serve.py --project ~/圣诞贺卡 [--port 5190] [--no-open]
    （也可以直接写：python3 serve.py ~/圣诞贺卡 5190）

输出：URL http://localhost:<端口>/  —— 端口被占用时自动往后找一个空的。

做两件事：
1. 把贺卡文件夹当成网站发出来（关掉缓存，改了文件刷新就能看到）。
2. 网页“装扮 → 保存到贺卡”时，把网页里的修改写回这个文件夹：
   - 文字（标题、送给、署名、祝福语、日期）写进 card.json
   - 新加的照片存到 photos/，新做的吉祥物存到 mini/，上传的音乐存到 music/
   - 原来的 card.json 先备份成 card.backup.json
   之后发布时用的就是这个文件夹，也就是修改后的版本。

只监听 127.0.0.1，别的电脑访问不到。
"""
import base64
import binascii
import json
import os
import re
import sys
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

MAX_BODY = 300 * 1024 * 1024          # 一次保存最多 300MB（照片多的时候够用）
DATA_URL = re.compile(r'^data:([\w/+.-]+);base64,(.*)$', re.S)
EXT = {'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png', 'image/webp': '.webp',
       'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/aac': '.aac',
       'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/ogg': '.ogg', 'audio/flac': '.flac'}
TEXT_KEYS = ('title', 'to', 'from', 'message', 'date')


def decode(data_url, kind):
    """data:...;base64,... → (字节, 扩展名)。只收图片或音频。"""
    m = DATA_URL.match(data_url or '')
    if not m:
        raise ValueError('不是有效的数据')
    mime = m.group(1).lower()
    if not mime.startswith(kind + '/') or mime not in EXT:
        raise ValueError('不支持的文件类型：' + mime)
    try:
        raw = base64.b64decode(m.group(2), validate=False)
    except binascii.Error:
        raise ValueError('数据损坏')
    return raw, EXT[mime]


def safe_rel(root, rel):
    """只接受贺卡文件夹里面已有文件的相对路径，防止写到/指到外面去。"""
    if not isinstance(rel, str) or not rel or rel.startswith(('/', '\\')) or ':' in rel:
        return None
    full = os.path.realpath(os.path.join(root, rel))
    if not full.startswith(os.path.realpath(root) + os.sep) or not os.path.isfile(full):
        return None
    return os.path.relpath(full, root).replace(os.sep, '/')


class Handler(SimpleHTTPRequestHandler):
    root = '.'

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, fmt, *args):
        pass

    def reply(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.split('?')[0] == '/__card/ping':
            return self.reply(200, {'ok': True, 'save': True})
        return super().do_GET()

    def do_POST(self):
        if self.path.split('?')[0] != '/__card/save':
            return self.reply(404, {'ok': False, 'error': '没有这个地址'})
        # 只接受本机网页发来的保存
        origin = self.headers.get('Origin') or ''
        if origin and not re.match(r'^https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$', origin):
            return self.reply(403, {'ok': False, 'error': '只能从本机的贺卡网页保存'})
        n = int(self.headers.get('Content-Length') or 0)
        if n <= 0 or n > MAX_BODY:
            return self.reply(413, {'ok': False, 'error': '内容太大或为空'})
        try:
            data = json.loads(self.rfile.read(n).decode('utf-8'))
            card = save(self.root, data)
        except ValueError as e:
            return self.reply(400, {'ok': False, 'error': str(e)})
        except Exception as e:  # noqa: BLE001
            return self.reply(500, {'ok': False, 'error': '保存失败：' + str(e)})
        return self.reply(200, {'ok': True, 'card': card})


def save(root, data):
    path = os.path.join(root, 'card.json')
    card = {}
    if os.path.isfile(path):
        with open(path, encoding='utf-8') as f:
            card = json.load(f)
        with open(os.path.join(root, 'card.backup.json'), 'w', encoding='utf-8') as f:
            json.dump(card, f, ensure_ascii=False, indent=2)
    stamp = time.strftime('%Y%m%d%H%M%S')

    def write(sub, name, raw):
        os.makedirs(os.path.join(root, sub), exist_ok=True)
        rel = f'{sub}/{name}'
        with open(os.path.join(root, rel), 'wb') as f:
            f.write(raw)
        return rel

    # 文字
    text = data.get('card') or {}
    for k in TEXT_KEYS:
        if k in text:
            card[k] = str(text[k] or '').strip()[:2000]

    # 照片：按网页里的顺序；原有的保留路径，新的写成文件
    photos = []
    for i, p in enumerate(data.get('photos') or []):
        cap = str((p or {}).get('caption') or '')[:200]
        if p.get('data'):
            raw, ext = decode(p['data'], 'image')
            item = {'src': write('photos', f'u{stamp}_{i:03d}{ext}', raw), 'caption': cap}
        else:
            rel = safe_rel(root, p.get('src'))
            if not rel:
                continue
            item = {'src': rel, 'caption': cap}
        # 缩略图：树上用的小图（网页生成好发过来），文件名跟着原图走
        th = p.get('thumb')
        if isinstance(th, str) and th.startswith('data:'):
            try:
                raw, ext = decode(th, 'image')
                stem = os.path.splitext(item['src'])[0]
                stem = stem[len('photos/'):] if stem.startswith('photos/') else stem
                item['thumb'] = write('photos/thumbs', stem.replace('/', '_') + ext, raw)
            except ValueError:
                pass
        elif isinstance(th, str) and th:
            rel = safe_rel(root, th)
            if rel:
                item['thumb'] = rel
        photos.append(item)
    card['photos'] = photos
    if 'cover' in data:   # 封面拼贴图被删掉时为空
        card['cover'] = safe_rel(root, data.get('cover')) or ''

    # 吉祥物：贺卡自带的那个（mini）+ 后加的（minis，已经按虚线轮廓对齐过的图）
    if 'mini' in data:
        card['mini'] = safe_rel(root, data.get('mini')) or ''
    minis = []
    for i, m in enumerate(data.get('minis') or []):
        if m.get('data'):
            raw, ext = decode(m['data'], 'image')
            minis.append(write('mini', f'm{stamp}_{i:02d}{ext}', raw))
        else:
            rel = safe_rel(root, m.get('src'))
            if rel:
                minis.append(rel)
    card['minis'] = minis

    # 音乐：上传了自己的就换成它
    mu = data.get('music')
    if isinstance(mu, dict) and mu.get('data'):
        raw, ext = decode(mu['data'], 'audio')
        card['music'] = write('music', f'mine{stamp}{ext}', raw)

    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(card, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)
    return card


def main():
    import argparse
    import webbrowser
    ap = argparse.ArgumentParser(description='本机打开圣诞贺卡（带“保存到贺卡”）')
    ap.add_argument('pos', nargs='*', help=argparse.SUPPRESS)
    ap.add_argument('--project')
    ap.add_argument('--port', type=int)
    ap.add_argument('--no-open', action='store_true', help='不自动打开浏览器')
    a = ap.parse_args()
    project = a.project or (a.pos[0] if a.pos else None)
    port = a.port or (int(a.pos[1]) if len(a.pos) > 1 else 5190)
    if not project:
        print(__doc__)
        sys.exit(1)
    root = os.path.realpath(os.path.expanduser(project))
    if not os.path.isfile(os.path.join(root, 'index.html')):
        print('ERROR 这个文件夹里没有 index.html，先运行 new_card.py：', root, flush=True)
        sys.exit(1)
    Handler.root = root
    os.chdir(root)
    srv = None
    for p in range(port, port + 30):   # 端口被占用就往后找
        try:
            srv = ThreadingHTTPServer(('127.0.0.1', p), Handler); port = p; break
        except OSError:
            continue
    if not srv:
        print('ERROR 找不到空闲端口', flush=True); sys.exit(1)
    url = f'http://localhost:{port}/'
    print('URL', url, flush=True)
    print(f'贺卡已启动（Ctrl+C 停止）', flush=True)
    if not a.no_open:
        try:
            webbrowser.open(url)
        except Exception:  # noqa: BLE001
            pass
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
