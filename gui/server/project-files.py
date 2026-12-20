"""Une opération locale, relative au dossier ouvert. Aucun contenu sur la ligne de commande."""
import base64
import hashlib
import json
import os
import stat
import sys

DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
LIMIT = 1024 * 1024
IMAGES = {".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".gif": "gif", ".webp": "webp"}


def allowed(name):
    return name.casefold() not in ("", ".", "..", ".git", ".harness-state") and "\x00" not in name


def listing(folder):
    entries = []
    with os.scandir(folder) as items:
        for item in items:
            if not allowed(item.name) or not (item.is_file(follow_symlinks=False) or item.is_dir(follow_symlinks=False)):
                continue
            entries.append(dict(name=item.name, directory=item.is_dir(follow_symlinks=False)))
            if len(entries) > 10000:
                return dict(error="Too many entries in this folder.")
    return dict(entries=sorted(entries, key=lambda e: (not e["directory"], e["name"].casefold())))


def project(root, request):
    op, path = request["op"], request["path"]
    parts = [] if op == "list" and not path else path.split("/")
    if not all(map(allowed, parts)):
        raise ValueError()
    # Ouvrir chaque répertoire par son parent, sans jamais suivre de lien, même pendant un renommage.
    folder = os.open(root, DIRECTORY)
    for part in parts if op == "list" else parts[:-1]:
        child = os.open(part, DIRECTORY, dir_fd=folder)
        os.close(folder)
        folder = child
    if op == "list":
        return listing(folder)

    name = parts[-1]
    image = IMAGES.get(os.path.splitext(name)[1].lower())
    limit = 4 * LIMIT if image else LIMIT
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError()
    with os.fdopen(fd, "rb") as source:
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
    if not os.access(name, os.W_OK, dir_fd=folder, follow_symlinks=False):
        return dict(error="This file is read-only.")
    # Écrire à côté de l'original. Une écriture incomplète ne doit pas abîmer le fichier.
    temp = ".octave-" + os.urandom(16).hex()
    output = os.open(temp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=folder)
    try:
        with os.fdopen(output, "wb") as target:
            target.write(content)
            target.flush()
            os.fchmod(output, info.st_mode & 0o777)
        current = os.stat(name, dir_fd=folder, follow_symlinks=False)
        if not os.path.samestat(current, info) or current.st_ctime_ns != info.st_ctime_ns:
            return dict(error="File changed on disk. Copy your edits and reopen the file.")
        os.replace(temp, name, src_dir_fd=folder, dst_dir_fd=folder)
    finally:
        try:
            os.unlink(temp, dir_fd=folder)
        except FileNotFoundError:
            pass
    return dict(version=hashlib.sha256(content).hexdigest())


try:
    print(json.dumps(project(sys.argv[1], json.load(sys.stdin)), ensure_ascii=False))
except (OSError, ValueError):
    print('{"error":"File or folder unavailable."}')
