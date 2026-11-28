#!/usr/bin/env python3
"""发布前把 three.js 和它的 addon 收成一个 vendor/bundle.js。

为什么需要：豆包 / 妙搭（doubao.link、feishu.link）这类发布链路会把
"被 index.html 间接引用"的 JS 重写到自己的 CDN（lf-miaoda-…feishucdn.com），
而那些文件在 CDN 上返回 403 AccessDenied，3D 引擎加载不起来，
页面就一直停在"正在准备贺卡…"。把 index.html 直接引用的模块收成一个文件后，
只剩下一个直接引用，不会再被中转，问题消失。

用法（只对分享副本做，不动项目本体）：
    python3 bundle_vendor.py --project ~/圣诞贺卡/share
输出：BUNDLE <文件> / SIZE <大小> / SKIP <原因> / ERROR <原因>
"""
import argparse, os, re, shutil, subprocess, sys

IMPORT_RE = re.compile(r"""import\s+(?:\*\s+as\s+(\w+)|\{([^}]*)\})\s+from\s+'three(?:/addons[^']*)?';""")


def main():
    ap = argparse.ArgumentParser(description='把 three.js 依赖收成单文件（发布到豆包/妙搭前用）')
    ap.add_argument('--project', required=True, help='要处理的分享副本目录，例如 ~/圣诞贺卡/share')
    a = ap.parse_args()

    root = os.path.realpath(os.path.expanduser(a.project))
    index = os.path.join(root, 'index.html')
    three = os.path.join(root, 'vendor', 'three.module.min.js')
    if not os.path.isfile(index):
        print('ERROR 目录里没有 index.html：', root, flush=True); sys.exit(1)
    if not os.path.isfile(three):
        print('SKIP 没有 vendor/three.module.min.js，这个项目不是圣诞贺卡网页', flush=True); return

    html = open(index, encoding='utf-8').read()
    if './vendor/bundle.js' in html:
        print('SKIP 已经打包过（index.html 用的就是 vendor/bundle.js）', flush=True); return
    if not re.search(r"from\s+'three'", html):
        print('SKIP index.html 没有引用 three，可能不是这个模板', flush=True); return

    npx = shutil.which('npx') or shutil.which('npx.cmd')
    if not npx:
        print('ERROR 需要 Node.js（npx 找不到）：请先安装 Node 16 以上再试', flush=True); sys.exit(1)

    # 依据 index.html 现有的 import 生成入口，名字原样再导出
    entry_lines = ["export * from './vendor/three.module.min.js';"]
    for m in IMPORT_RE.finditer(html):
        names = m.group(2)
        if not names:
            continue  # import * as THREE 已经由上面的 export * 覆盖
        spec = m.group(0)
        path = re.search(r"from\s+'([^']+)'", spec).group(1)
        if not path.startswith('three/'):
            continue  # 'three' 自带，不用再导出
        rel = 'vendor/' + path[len('three/'):]          # three/addons/x.js → vendor/addons/x.js
        entry_lines.append("export {%s} from './%s';" % (names.strip(), rel))
    if len(entry_lines) < 2:
        print('ERROR index.html 里没找到 three/addons 的具名 import，无法打包', flush=True); sys.exit(1)

    entry = os.path.join(root, '.bundle-entry.mjs')
    open(entry, 'w', encoding='utf-8').write('\n'.join(entry_lines) + '\n')

    out = os.path.join(root, 'vendor', 'bundle.js')
    cmd = [npx, '--yes', 'esbuild', '.bundle-entry.mjs', '--bundle', '--format=esm',
           '--alias:three=./vendor/three.module.min.js', '--outfile=vendor/bundle.js']
    try:
        r = subprocess.run(cmd, cwd=root, capture_output=True, text=True, timeout=300)
    finally:
        if os.path.isfile(entry):
            os.remove(entry)
    if r.returncode != 0 or not os.path.isfile(out):
        tail = (r.stderr or r.stdout or '').strip().splitlines()[-3:]
        print('ERROR esbuild 打包失败：', ' / '.join(tail), flush=True)
        print('      没装 esbuild 或者没网时可以手动在项目里跑一遍同样的命令', flush=True)
        sys.exit(1)

    # index.html 改成只引用这一个文件（原来的 importmap 留着也不影响）
    html2 = re.sub(r"from\s+'three';", "from './vendor/bundle.js';", html)
    html2 = re.sub(r"from\s+'three/addons/[^']*';", "from './vendor/bundle.js';", html2)
    tmp = index + '.tmp'
    open(tmp, 'w', encoding='utf-8').write(html2)
    os.replace(tmp, index)

    print('BUNDLE', out, flush=True)
    print('SIZE %.0f KB' % (os.path.getsize(out) / 1024), flush=True)


if __name__ == '__main__':
    main()
