#!/usr/bin/env python3
"""生成用来发布 / 分享的“分享副本”（只用 Python 3 标准库；macOS 上用系统自带 sips 缩小照片）

  python3 build_share.py --project ~/圣诞贺卡                    # 生成 ~/圣诞贺卡/share/ 和 share.zip
  python3 build_share.py --project ~/圣诞贺卡 --budget-mb 48     # 豆包：压到 48MB 以内
  python3 build_share.py --project ~/圣诞贺卡 --budget-mb 19     # 飞书妙搭
  python3 build_share.py --project ~/圣诞贺卡 --out ~/圣诞贺卡/share-edgeone   # EdgeOne
  python3 build_share.py --project ~/圣诞贺卡 --no-music          # 不带背景音乐（换成网页里合成的圣诞曲）

副本里只有网页、card.json 和 card.json 真正用到的照片 / 吉祥物 / 封面 / 音乐：
  - 不带 card.backup.json、share 之外的杂物、浏览器里没保存的修改（发布前先在网页里点“保存到贺卡”）
  - 照片去掉 EXIF / XMP / IPTC 等元数据：GPS 定位、相机型号都不会带出去（只保留照片方向）
  - 给了 --budget-mb 时，超了就把照片逐步缩小（长边 2048 → 1600 → 1280 → 1024，JPEG 质量 82 → 72）

输出：CARD <送给> / <署名> / PHOTOS <张数> / MINIS <个数> / COVER yes|no / MUSIC <文件>|none
      STRIPPED <张数> / RESIZED <说明> / CHECK <字段> <原因> <片段>（让用户决定要不要改）
      SIZE <大小> / BUDGET ok|over <说明> / OUT <目录> / ZIP <文件> / SKIP <缺失的文件> / ERROR <原因>
"""
import argparse, json, os, re, shutil, struct, subprocess, sys, tempfile, zipfile, platform

MARK = '.christmas-card-share'
KEEP = ('.edgeone',)          # 发布工具在副本里留下的项目关联（EdgeOne），重建时保留、不计入体积、不打包
IMGX = {'.jpg', '.jpeg', '.png', '.webp', '.gif'}
CARD_KEYS = ('title', 'to', 'from', 'message', 'date', 'theme', 'photos', 'music', 'cover', 'mini', 'minis', 'snow')


def walk_files(d):
    for dp, dirs, ns in os.walk(d):
        dirs[:] = [x for x in dirs if x not in KEEP]
        for n in ns:
            if n != MARK: yield os.path.join(dp, n)


SENSITIVE = [                                   # 只是提醒：命中后让用户决定这段要不要分享（--exclude / --no-text）
    ('手机号', re.compile(r'(?<!\d)1[3-9]\d{9}(?!\d)')),
    ('身份证号', re.compile(r'(?<!\d)\d{17}[\dXx](?!\d)')),
    ('邮箱', re.compile(r'[\w.+-]+@[\w-]+\.[\w.]+')),
    ('提到了别人（@）', re.compile(r'(?<![\w.+-])@[\w一-鿿-]{1,20}')),
    ('门牌地址', re.compile(r'[一-鿿]{2,}(路|街|巷|弄)\d+号|\d+(栋|幢|单元)\d*')),
]


def say(tag, *parts):
    print(tag, *parts, flush=True)


# ------------------------------------------------------------ 去元数据
def jpeg_orientation(app1):
    """从 APP1 Exif 段里读出 Orientation（1–8），读不到返回 1。"""
    try:
        t = app1[6:]
        le = t[:2] == b'II'; E = '<' if le else '>'
        off = struct.unpack(E + 'I', t[4:8])[0]; n = struct.unpack(E + 'H', t[off:off + 2])[0]
        for i in range(n):
            e = t[off + 2 + i * 12: off + 14 + i * 12]
            if struct.unpack(E + 'H', e[:2])[0] == 0x0112:
                v = struct.unpack(E + 'H', e[8:10])[0]
                return v if 1 <= v <= 8 else 1
    except Exception:
        pass
    return 1


def minimal_exif(orient):
    tiff = b'MM\x00*' + struct.pack('>I', 8) + struct.pack('>H', 1) + \
           struct.pack('>HHIHH', 0x0112, 3, 1, orient, 0) + struct.pack('>I', 0)
    body = b'Exif\x00\x00' + tiff
    return b'\xff\xe1' + struct.pack('>H', len(body) + 2) + body


def strip_jpeg(data):
    if data[:2] != b'\xff\xd8': return data, False
    out, pos, orient, removed = [b'\xff\xd8'], 2, 1, False
    while pos + 4 <= len(data):
        if data[pos] != 0xff: return data, False                 # 结构异常：原样返回，交给调用方决定
        m = data[pos + 1]
        if m == 0xff: pos += 1; continue
        if m == 0xda:                                           # 开始扫描：后面是图像数据，原样保留
            out.append(data[pos:]); break
        if 0xd0 <= m <= 0xd9 or m == 0x01:
            out.append(data[pos:pos + 2]); pos += 2; continue
        ln = struct.unpack('>H', data[pos + 2:pos + 4])[0]; seg = data[pos:pos + 2 + ln]
        payload = seg[4:]
        if m == 0xe1:                                           # Exif / XMP
            if payload[:6] == b'Exif\x00\x00': orient = jpeg_orientation(payload)
            removed = True
        elif m in (0xed, 0xfe) or (m == 0xe2 and not payload.startswith(b'ICC_PROFILE')) or 0xe3 <= m <= 0xef and m != 0xee:
            removed = True                                       # IPTC / 注释 / 厂商私有段（保留 ICC 色彩和 Adobe 段）
        else:
            out.append(seg)
        pos += 2 + ln
    else:
        return data, False
    if orient != 1: out.insert(1, minimal_exif(orient))
    return b''.join(out), removed


def strip_png(data):
    if data[:8] != b'\x89PNG\r\n\x1a\n': return data, False
    out, pos, removed = [data[:8]], 8, False
    while pos + 8 <= len(data):
        ln = struct.unpack('>I', data[pos:pos + 4])[0]; typ = data[pos + 4:pos + 8]; chunk = data[pos:pos + 12 + ln]
        if typ in (b'tEXt', b'iTXt', b'zTXt', b'eXIf', b'tIME'): removed = True
        else: out.append(chunk)
        pos += 12 + ln
        if typ == b'IEND': break
    return b''.join(out), removed


def strip_webp(data):
    if data[:4] != b'RIFF' or data[8:12] != b'WEBP': return data, False
    out, pos, removed = [], 12, False
    while pos + 8 <= len(data):
        typ = data[pos:pos + 4]; ln = struct.unpack('<I', data[pos + 4:pos + 8])[0]; chunk = data[pos:pos + 8 + ln + (ln & 1)]
        if typ in (b'EXIF', b'XMP '): removed = True
        else:
            if typ == b'VP8X': chunk = chunk[:8] + bytes([chunk[8] & ~0x0c]) + chunk[9:]   # 清掉“有 EXIF/XMP”标志
            out.append(chunk)
        pos += 8 + ln + (ln & 1)
    body = b'WEBP' + b''.join(out)
    return b'RIFF' + struct.pack('<I', len(body)) + body, removed


def strip_meta(data, ext):
    return {'.jpg': strip_jpeg, '.png': strip_png, '.webp': strip_webp}.get(ext, lambda d: (d, False))(data)


def can_resize():
    return platform.system() == 'Darwin' and bool(shutil.which('sips'))


def image_size(path):
    try:
        r = subprocess.run(['sips', '-g', 'pixelWidth', '-g', 'pixelHeight', path], capture_output=True, text=True, timeout=30)
        w = int(re.search(r'pixelWidth: (\d+)', r.stdout).group(1)); h = int(re.search(r'pixelHeight: (\d+)', r.stdout).group(1))
        return w, h
    except Exception:
        return None


def resize(src, dst, max_side, quality):
    """macOS sips 等比缩小到长边 max_side、JPEG 按 quality 重存；没做任何事返回 False。"""
    if not can_resize(): return False
    wh = image_size(src)
    jpeg = open(src, 'rb').read(2) == b'\xff\xd8'
    if not wh or (max(wh) <= max_side and not jpeg): return False
    cmd = ['sips'] + (['-s', 'formatOptions', str(quality)] if jpeg else []) + (['-Z', str(max_side)] if max(wh) > max_side else [])
    try:
        subprocess.run(cmd + [src, '--out', dst], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
        return os.path.exists(dst)
    except Exception:
        return False


def tar_size(d):
    import tarfile
    with tempfile.TemporaryFile() as f:
        with tarfile.open(fileobj=f, mode='w:gz') as t:
            for p in sorted(walk_files(d)): t.add(p, os.path.relpath(p, d))
        return f.tell()


def main():
    ap = argparse.ArgumentParser(description='生成用于发布 / 分享的圣诞贺卡静态副本')
    ap.add_argument('--project', required=True)
    ap.add_argument('--out', help='副本目录，默认 <项目>/share')
    ap.add_argument('--budget-mb', type=float, help='副本打包后的上限（MB），超了自动缩小照片')
    ap.add_argument('--no-music', action='store_true', help='不带背景音乐')
    ap.add_argument('--no-zip', action='store_true', help='不生成 share.zip')
    a = ap.parse_args()

    project = os.path.realpath(os.path.expanduser(a.project))
    cpath = os.path.join(project, 'card.json')
    if not os.path.isfile(os.path.join(project, 'index.html')): say('ERROR', '项目里没有 index.html，先运行 new_card.py'); sys.exit(1)
    out = os.path.realpath(os.path.expanduser(a.out)) if a.out else os.path.join(project, 'share')
    if out == project or project.startswith(out + os.sep):
        say('ERROR', '--out 不能是项目目录本身或它的上级'); sys.exit(1)
    if os.path.exists(out):
        if not os.path.exists(os.path.join(out, MARK)):
            say('ERROR', f'{out} 已存在且不是之前生成的分享副本，换一个 --out'); sys.exit(1)
        for n in os.listdir(out):            # 清空旧副本（保留 EdgeOne 的项目关联）
            if n in KEEP: continue
            p = os.path.join(out, n)
            shutil.rmtree(p) if os.path.isdir(p) else os.remove(p)
    os.makedirs(out, exist_ok=True)
    open(os.path.join(out, MARK), 'w').write('christmas-card share copy\n')

    card = {}
    if os.path.isfile(cpath):
        with open(cpath, encoding='utf-8') as f: card = json.load(f)
    card = {k: v for k, v in card.items() if k in CARD_KEYS}

    for n in ('index.html', 'mini.js'): shutil.copy2(os.path.join(project, n), os.path.join(out, n))
    shutil.copytree(os.path.join(project, 'vendor'), os.path.join(out, 'vendor'), dirs_exist_ok=True)

    def ok(rel):
        if not isinstance(rel, str) or not rel: return None
        full = os.path.realpath(os.path.join(project, rel))
        if not full.startswith(project + os.sep) or not os.path.isfile(full): say('SKIP', rel); return None
        return os.path.relpath(full, project).replace(os.sep, '/')

    images, stripped = [], 0
    def put(rel):
        nonlocal stripped
        dst = os.path.join(out, rel); os.makedirs(os.path.dirname(dst), exist_ok=True)
        ext = os.path.splitext(rel)[1].lower(); ext = '.jpg' if ext == '.jpeg' else ext
        data = open(os.path.join(project, rel), 'rb').read()
        if ext in IMGX:
            data, rm = strip_meta(data, ext); stripped += rm; images.append(dst)
        open(dst, 'wb').write(data)

    photos = []
    for p in card.get('photos') or []:
        src = p.get('src') if isinstance(p, dict) else p
        rel = ok(src)
        if not rel: continue
        put(rel); item = {'src': rel, 'caption': (p.get('caption') if isinstance(p, dict) else '') or ''}
        th = p.get('thumb') if isinstance(p, dict) else None
        th = ok(th) if th else None
        if not th and can_resize():   # 没有缩略图：在副本里补一张（短边 480），对方打开时先只下载小图
            stem = os.path.splitext(rel)[0]; stem = stem[len('photos/'):] if stem.startswith('photos/') else stem
            th = 'photos/thumbs/' + stem.replace('/', '_') + '.jpg'; dst = os.path.join(out, th)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            wh = image_size(os.path.join(project, rel))
            side = (max(wh) if min(wh) <= 480 else -(-480 * max(wh) // min(wh))) if wh else 640
            try:
                subprocess.run(['sips', '-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-Z', str(side), os.path.join(project, rel), '--out', dst],
                               check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
                data, rm = strip_meta(open(dst, 'rb').read(), '.jpg'); open(dst, 'wb').write(data); stripped += rm
                item['thumb'] = th
            except Exception:
                pass
        elif th:
            put(th); item['thumb'] = th
        photos.append(item)
    card['photos'] = photos
    for k in ('cover', 'mini'):
        if k in card:
            rel = ok(card[k]); card[k] = rel or ''
            if rel: put(rel)
    if 'mini' not in card and os.path.isfile(os.path.join(project, 'mini', 'santa.jpg')):
        put('mini/santa.jpg')          # 网页默认的吉祥物
    minis = []
    for m in card.get('minis') or []:
        rel = ok(m)
        if rel: put(rel); minis.append(rel)
    card['minis'] = minis
    music = card.get('music', 'music/bgm.mp3')
    if a.no_music: card['music'] = ''
    else:
        rel = ok(music); card['music'] = rel or ''
        if rel: put(rel)
    with open(os.path.join(out, 'card.json'), 'w', encoding='utf-8') as f: json.dump(card, f, ensure_ascii=False, indent=2)

    for k in ('to', 'from', 'title', 'message', 'date'):
        v = str(card.get(k) or '')
        for why, rx in SENSITIVE:
            hit = rx.search(v)
            if hit: say('CHECK', k, why, '「' + v[max(0, hit.start() - 8):hit.end() + 8].replace('\n', ' ') + '」')
    for p in photos:
        for why, rx in SENSITIVE:
            hit = rx.search(p['caption'])
            if hit: say('CHECK', 'caption ' + p['src'], why, '「' + p['caption'] + '」')

    resized, note = 0, '（未缩小）'
    if a.budget_mb:
        limit = a.budget_mb * 1048576
        for side, q in ((2048, 82), (1600, 82), (1280, 78), (1024, 72)):
            if tar_size(out) <= limit: break
            if not can_resize(): say('RESIZED', '超了但这台电脑不能自动缩小照片（不是 macOS）：请减少照片或去掉音乐'); break
            n = 0
            for dst in images:
                if '/photos/' not in dst.replace(os.sep, '/') and not os.path.basename(dst).startswith('cover'): continue
                if '/photos/thumbs/' in dst.replace(os.sep, '/'): continue   # 缩略图本来就很小
                tmp = dst + '.tmp' + os.path.splitext(dst)[1]
                if resize(dst, tmp, side, q):
                    data, _ = strip_meta(open(tmp, 'rb').read(), os.path.splitext(dst)[1].lower()); open(dst, 'wb').write(data); os.remove(tmp); n += 1
            resized, note = n, f'张照片缩到长边 {side}、质量 {q}'
    tz = tar_size(out)
    size = sum(os.path.getsize(p) for p in walk_files(out))
    say('CARD', card.get('to', ''), '/', card.get('from', ''))
    say('PHOTOS', len(photos)); say('MINIS', len(minis) + (1 if card.get('mini', 'x') else 0)); say('COVER', 'yes' if card.get('cover') else 'no')
    say('MUSIC', card['music'] or 'none', '（提醒用户：歌曲可能有版权）' if card['music'] else '')
    say('STRIPPED', stripped, '张图片去掉了元数据（含 GPS 定位）'); say('RESIZED', resized, note)
    say('SIZE', f'{size / 1048576:.1f}MB', f'打包后约 {tz / 1048576:.1f}MB')
    if a.budget_mb: say('BUDGET', 'ok' if tz <= a.budget_mb * 1048576 else 'over', f'打包后约 {tz / 1048576:.1f}MB / 上限 {a.budget_mb}MB')
    say('OUT', out)
    if not a.no_zip:
        zp = os.path.join(os.path.dirname(out), os.path.basename(out) + '.zip')
        with zipfile.ZipFile(zp, 'w', zipfile.ZIP_DEFLATED) as z:
            for p in sorted(walk_files(out)): z.write(p, os.path.relpath(p, out))
        say('ZIP', zp)


if __name__ == '__main__':
    main()
