#!/usr/bin/env python3
"""新建（或更新）一张 3D 圣诞贺卡项目。只用 Python 3 标准库。

  python3 new_card.py --dir ~/圣诞贺卡                                   # 用示例内容先跑起来
  python3 new_card.py --dir ~/圣诞贺卡 --to 小林 --from 阿杰 \\
      --message "圣诞快乐！\\n明年也要一起去看雪。" --date 2026.12.25 \\
      --photos ~/Pictures/我们 a.jpg b.heic --music ~/Music/song.mp3 --cover cover.png

做的事：
  1. 把网页（index.html、mini.js、vendor/、默认吉祥物、默认音乐）复制进项目。
     已有项目再运行：只更新网页文件，不动 card.json、照片和用户自己的东西。
  2. 写 card.json：只改命令里给了的字段，没给的保持原样（新项目用默认值）。
  3. --photos：把照片（文件、文件夹都行）复制进 photos/，接在原有照片后面；内容一样的不重复加。
     HEIC 在 macOS 上自动转成 JPEG；其他系统跳过并提示。
  4. --music：复制进 music/ 并设成背景音乐。--cover：AI 拼贴图，挂在树上第一张。

输出（每行一个大写标签开头）：PROJECT / CARD <字段> / PHOTO <路径> / SKIP <原因> / MUSIC / COVER / DONE / ERROR
"""
import argparse, hashlib, json, os, re, shutil, subprocess, sys

S = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(S, 'assets', 'site')
IMG = {'.jpg', '.jpeg', '.png', '.webp', '.gif'}
HEIC = {'.heic', '.heif'}
AUDIO = {'.mp3', '.m4a', '.aac', '.wav', '.ogg', '.flac'}
DEFAULT = {'title': 'Merry Christmas', 'to': '亲爱的你', 'from': '', 'message': '', 'date': '', 'theme': 'classic',
           'photos': [], 'music': 'music/bgm.mp3', 'cover': '', 'mini': 'mini/santa.jpg', 'minis': []}


def say(tag, *parts):
    print(tag, *parts, flush=True)


def copy_site(dst):
    """网页文件每次都更新；默认吉祥物、默认音乐只在缺的时候放进去。"""
    for name in ('index.html', 'mini.js'):
        shutil.copy2(os.path.join(SITE, name), os.path.join(dst, name))
    shutil.copytree(os.path.join(SITE, 'vendor'), os.path.join(dst, 'vendor'), dirs_exist_ok=True)
    for sub, name in (('mini', 'santa.jpg'), ('music', 'bgm.mp3')):
        src, out = os.path.join(SITE, sub, name), os.path.join(dst, sub, name)
        if os.path.isfile(src) and not os.path.exists(out):
            os.makedirs(os.path.dirname(out), exist_ok=True)
            shutil.copy2(src, out)


def sha1(path):
    h = hashlib.sha1()
    with open(path, 'rb') as f:
        for b in iter(lambda: f.read(1 << 20), b''):
            h.update(b)
    return h.hexdigest()


def walk(paths):
    for p in paths:
        p = os.path.expanduser(p)
        if os.path.isdir(p):
            for root, _, files in os.walk(p):
                for f in sorted(files):
                    if not f.startswith('.'):
                        yield os.path.join(root, f)
        elif os.path.isfile(p):
            yield p
        else:
            say('SKIP', p, '找不到')


def add_photos(dst, card, paths):
    os.makedirs(os.path.join(dst, 'photos'), exist_ok=True)
    have = set()
    for p in card['photos']:
        f = os.path.join(dst, p['src'])
        if os.path.isfile(f):
            have.add(sha1(f))
    n = len(card['photos'])
    for src in walk(paths):
        ext = os.path.splitext(src)[1].lower()
        if ext not in IMG | HEIC:
            continue
        digest = sha1(src)
        if digest in have:
            say('SKIP', src, '已经加过了'); continue
        out_ext = '.jpg' if ext in HEIC or ext == '.jpeg' else ext
        n += 1
        while os.path.exists(os.path.join(dst, f'photos/{n:03d}{out_ext}')):   # 不覆盖已有文件
            n += 1
        out = f'photos/{n:03d}{out_ext}'
        if ext in HEIC:
            if sys.platform != 'darwin' or subprocess.run(['sips', '-s', 'format', 'jpeg', src, '--out', os.path.join(dst, out)], capture_output=True).returncode:
                say('SKIP', src, 'HEIC 只能在 macOS 上自动转换，请先导出成 JPEG'); n -= 1; continue
        else:
            shutil.copy2(src, os.path.join(dst, out))
        have.add(digest)
        card['photos'].append({'src': out, 'caption': ''})
        say('PHOTO', out)


THUMB = 480   # 树上照片用的小图：短边 480（网页只在点开看大图时才加载原图）


def make_thumbs(dst, card):
    """macOS 上用系统自带 sips 给没有缩略图的照片生成 photos/thumbs/*.jpg，写进 card.json 的 thumb。
    其他系统跳过：网页会自己在内存里缩小，只是打开时要先下载原图。"""
    if sys.platform != 'darwin' or not shutil.which('sips'):
        return 0
    made = 0
    for p in card['photos']:
        th = p.get('thumb')
        if th and os.path.isfile(os.path.join(dst, th)):
            continue
        src = os.path.join(dst, p['src'])
        if not os.path.isfile(src):
            continue
        stem = os.path.splitext(p['src'])[0]
        stem = stem[len('photos/'):] if stem.startswith('photos/') else stem
        rel = 'photos/thumbs/' + stem.replace('/', '_') + '.jpg'
        os.makedirs(os.path.join(dst, 'photos', 'thumbs'), exist_ok=True)
        try:
            r = subprocess.run(['sips', '-g', 'pixelWidth', '-g', 'pixelHeight', src], capture_output=True, text=True, timeout=30)
            w, h = (int(v) for v in re.findall(r'pixel(?:Width|Height):\s*(\d+)', r.stdout)[:2])
            side = max(w, h) if min(w, h) <= THUMB else -(-THUMB * max(w, h) // min(w, h))
            ok = subprocess.run(['sips', '-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-Z', str(side), src,
                                 '--out', os.path.join(dst, rel)], capture_output=True, timeout=120).returncode == 0
        except Exception:  # noqa: BLE001
            ok = False
        if ok and os.path.isfile(os.path.join(dst, rel)):
            p['thumb'] = rel
            made += 1
    return made


def main():
    ap = argparse.ArgumentParser(description='新建或更新 3D 圣诞贺卡项目')
    ap.add_argument('--dir', required=True, help='项目文件夹，例如 ~/圣诞贺卡')
    ap.add_argument('--to', help='送给谁（封面上的 To 某某）')
    ap.add_argument('--from', dest='frm', help='署名')
    ap.add_argument('--title', help='标题，默认 Merry Christmas')
    ap.add_argument('--message', help='祝福语；用 \\n 分行')
    ap.add_argument('--message-file', help='从文本文件读祝福语')
    ap.add_argument('--date', help='日期，例如 2026.12.25')
    ap.add_argument('--photos', nargs='+', help='照片文件或文件夹')
    ap.add_argument('--music', help='背景音乐文件（用户自己有权使用的）')
    ap.add_argument('--cover', help='AI 照片拼贴图（见 references/cover-art.md）')
    a = ap.parse_args()

    dst = os.path.abspath(os.path.expanduser(a.dir))
    if os.path.realpath(dst).startswith(os.path.realpath(S) + os.sep):
        say('ERROR', '项目不能放在 skill 目录里'); sys.exit(1)
    os.makedirs(dst, exist_ok=True)
    copy_site(dst)
    say('PROJECT', dst)

    path = os.path.join(dst, 'card.json')
    card = json.loads(json.dumps(DEFAULT))   # 深拷贝，别改到默认值
    if os.path.isfile(path):
        with open(path, encoding='utf-8') as f:
            card.update(json.load(f))
    msg = a.message
    if a.message_file:
        with open(os.path.expanduser(a.message_file), encoding='utf-8') as f:
            msg = f.read()
    if msg is not None:
        msg = msg.replace('\\n', '\n').strip()
    for k, v in (('to', a.to), ('from', a.frm), ('title', a.title), ('message', msg), ('date', a.date)):
        if v is not None:
            card[k] = v.strip(); say('CARD', k, card[k].replace('\n', ' / '))
    if a.photos:
        add_photos(dst, card, a.photos)
    if a.music:
        src = os.path.expanduser(a.music); ext = os.path.splitext(src)[1].lower()
        if not os.path.isfile(src) or ext not in AUDIO:
            say('SKIP', a.music, '不是能用的音乐文件')
        else:
            os.makedirs(os.path.join(dst, 'music'), exist_ok=True)
            out = 'music/mine' + ext; shutil.copy2(src, os.path.join(dst, out)); card['music'] = out; say('MUSIC', out)
    if a.cover:
        src = os.path.expanduser(a.cover); ext = os.path.splitext(src)[1].lower()
        if not os.path.isfile(src) or ext not in IMG:
            say('SKIP', a.cover, '不是能用的图片')
        else:
            out = 'cover' + ('.jpg' if ext == '.jpeg' else ext); shutil.copy2(src, os.path.join(dst, out)); card['cover'] = out; say('COVER', out)
    if card['photos']:
        n = make_thumbs(dst, card)
        if n: say('THUMBS', n, '张照片生成了缩略图（树上用小图，点开才加载原图）')

    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(card, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)
    say('DONE', path, f"photos={len(card['photos'])}")


if __name__ == '__main__':
    main()
