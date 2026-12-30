"""Accès POSIX, par rapport au descripteur du dossier ouvert."""
from contextlib import contextmanager
import os


@contextmanager
def folder(root, parts):
    directory = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open(root, directory)
    try:
        for part in parts:
            child = os.open(part, directory, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def entries(folder):
    with os.scandir(folder) as items:
        for item in items:
            if item.is_file(follow_symlinks=False) or item.is_dir(follow_symlinks=False):
                yield item.name, item.is_dir(follow_symlinks=False)


def source(folder, name, save):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    return os.fdopen(fd, "rb")


def replace(folder, name, source_file, info, content):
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
            return False
        os.replace(temp, name, src_dir_fd=folder, dst_dir_fd=folder)
    finally:
        try:
            os.unlink(temp, dir_fd=folder)
        except FileNotFoundError:
            pass
    return True
