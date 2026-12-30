"""Une opération locale, relative au dossier ouvert. Aucun contenu sur la ligne de commande."""
import base64
import hashlib
import json
import os
import stat
import sys

# -I ne place ni le dossier de lancement ni celui du script dans sys.path.
sys.path.append(os.path.dirname(__file__))
if os.name == "nt":
    import project_windows as io
else:
    import project_posix as io

LIMIT = 1024 * 1024
IMAGES = {".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".gif": "gif", ".webp": "webp"}


def allowed(name):
    return name.casefold() not in ("", ".", "..", ".git", ".harness-state") and "\x00" not in name


def listing(folder):
    entries = []
    for name, directory in io.entries(folder):
        if not allowed(name):
            continue
        entries.append(dict(name=name, directory=directory))
        if len(entries) > 10000:
            return dict(error="Too many entries in this folder.")
    return dict(entries=sorted(entries, key=lambda e: (not e["directory"], e["name"].casefold())))


def project(root, request):
    op, path = request["op"], request["path"]
    parts = [] if op == "list" and not path else path.split("/")
    if not all(map(allowed, parts)):
        raise ValueError()
    # Ouvrir chaque répertoire par son parent, sans jamais suivre de lien, même pendant un renommage.
    with io.folder(root, parts if op == "list" else parts[:-1]) as folder:
        if op == "list":
            return listing(folder)
        with io.source(folder, parts[-1], op == "save") as source:
            return edit(folder, parts[-1], source, request)


def edit(folder, name, source, request):
    op = request["op"]
    image = IMAGES.get(os.path.splitext(name)[1].lower())
    limit = 4 * LIMIT if image else LIMIT
    info = os.fstat(source.fileno())
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError()
    data = source.read(limit + 1)
    if len(data) > limit:
        return dict(error="File too large to preview.")
    if image and op == "read":
        return dict(image=f"data:image/{image};base64," + base64.b64encode(data).decode("ascii"))
    if image or b"\0" in data:
        return dict(error="Binary file. No text preview available.")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return dict(error="Only UTF-8 text files can be opened.")
    version = hashlib.sha256(data).hexdigest()
    if op == "read":
        return dict(text=text, version=version)
    if request["version"] != version:
        return dict(error="File changed on disk. Copy your edits and reopen the file.")
    content = request["text"].encode("utf-8")
    if len(content) > LIMIT or b"\0" in content:
        return dict(error="Expected a text file up to 1 MiB.")
    if os.name != "nt" and not os.access(name, os.W_OK, dir_fd=folder, follow_symlinks=False):
        return dict(error="This file is read-only.")
    if not io.replace(folder, name, source, info, content):
        return dict(error="File changed on disk. Copy your edits and reopen the file.")
    return dict(version=hashlib.sha256(content).hexdigest())


try:
    print(json.dumps(project(sys.argv[1], json.load(sys.stdin)), ensure_ascii=False))
except (OSError, ValueError):
    print('{"error":"File or folder unavailable."}')
