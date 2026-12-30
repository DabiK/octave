"""Accès NT par descripteur parent, analogue à openat(..., O_NOFOLLOW).

Le lanceur fournit la racine. Un nom du client n'est *jamais* concaténé à
un chemin pour ouvrir, énumérer, remplacer ou supprimer un objet Windows.
"""
import ctypes as c
from ctypes import wintypes as w
from contextlib import contextmanager, ExitStack
import msvcrt
import os
import stat

kernel = c.WinDLL("kernel32", use_last_error=True)
security = c.WinDLL("advapi32", use_last_error=True)
nt = c.WinDLL("ntdll")


class UnicodeString(c.Structure):
    _fields_ = [("length", w.USHORT), ("maximum", w.USHORT), ("buffer", w.LPWSTR)]


class Attributes(c.Structure):
    _fields_ = [("length", w.ULONG), ("root", w.HANDLE), ("name", c.POINTER(UnicodeString)),
                ("flags", w.ULONG), ("security", w.LPVOID), ("qos", w.LPVOID)]


class Rename(c.Structure):
    _fields_ = [("flags", w.ULONG), ("root", w.HANDLE), ("length", w.ULONG), ("name", w.WCHAR * 256)]


class BasicInfo(c.Structure):
    _fields_ = [("times", c.c_longlong * 4), ("attributes", w.DWORD)]


# Le type du résultat de CreateFileW et celui des arguments HANDLE doivent
# conserver tous les bits d'un pointeur, y compris en Python 64 bits.
kernel.CreateFileW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, w.LPVOID, w.DWORD, w.DWORD, w.HANDLE]
kernel.CreateFileW.restype = w.HANDLE
kernel.GetFinalPathNameByHandleW.argtypes = [w.HANDLE, w.LPWSTR, w.DWORD, w.DWORD]
kernel.GetFileInformationByHandleEx.argtypes = [w.HANDLE, c.c_int, w.LPVOID, w.DWORD]
kernel.CloseHandle.argtypes = [w.HANDLE]
security.GetKernelObjectSecurity.argtypes = [w.HANDLE, w.DWORD, w.LPVOID, w.DWORD, c.POINTER(w.DWORD)]
nt.NtSetInformationFile.argtypes = [w.HANDLE, w.LPVOID, w.LPVOID, w.ULONG, c.c_int]

READ_DATA, WRITE_DATA, READ_ATTRIBUTES = 1, 2, 0x80
DELETE, READ_CONTROL, SYNCHRONIZE = 0x10000, 0x20000, 0x100000
SHARE_READ, SHARE_WRITE, SHARE_DELETE = 1, 2, 4
DIRECTORY, NON_DIRECTORY, SYNCHRONOUS, OPEN_REPARSE = 1, 0x40, 0x20, 0x200000
FILE_OPEN, FILE_CREATE = 1, 2
OBJ_DONT_REPARSE = 0x1000


def check(status):
    if status < 0:
        raise c.WinError(nt.RtlNtStatusToDosError(status))


def inspect(handle, name=None):
    info = BasicInfo()
    if not kernel.GetFileInformationByHandleEx(handle, 0, c.byref(info), c.sizeof(info)):
        raise c.WinError(c.get_last_error())
    if info.attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError()
    if name is not None:
        # FILE_NAME_NORMALIZED développe aussi les alias 8.3 de .git et .harness-state.
        path = c.create_unicode_buffer(32768)
        n = kernel.GetFinalPathNameByHandleW(handle, path, len(path), 0)
        if not 0 < n < len(path) or os.path.basename(path.value) != name:
            raise ValueError()
    return info


def relative(parent, name, *, directory=False, save=False, descriptor=None):
    if not name or name in (".", "..") or os.path.isreserved(name) or any(ch in name for ch in "\\/:\0"):
        raise ValueError()
    length = len(name.encode("utf-16-le"))
    if length > 510:
        raise ValueError()
    text = UnicodeString(length, length, name)
    attrs = Attributes(c.sizeof(Attributes), parent, c.pointer(text), OBJ_DONT_REPARSE, descriptor, None)
    access = SYNCHRONIZE | READ_ATTRIBUTES | READ_DATA
    sharing = SHARE_READ | SHARE_WRITE
    mode = FILE_OPEN
    if descriptor is not None:
        access = SYNCHRONIZE | WRITE_DATA | DELETE
        sharing = 0
        mode = FILE_CREATE
    elif save:
        # Refuser aussi un fichier accessible en lecture mais sans droit d'écriture.
        access |= WRITE_DATA | READ_CONTROL
        sharing = SHARE_READ | SHARE_DELETE
    flags = OPEN_REPARSE | SYNCHRONOUS | (DIRECTORY if directory else NON_DIRECTORY)
    handle = w.HANDLE()
    io = (c.c_size_t * 2)()
    check(nt.NtCreateFile(c.byref(handle), access, c.byref(attrs), io, None, 0,
                          sharing, mode, flags, None, 0))
    return handle.value


@contextmanager
def folder(root, parts):
    # FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS
    handle = kernel.CreateFileW(root, READ_DATA | READ_ATTRIBUTES, SHARE_READ | SHARE_WRITE,
                                None, 3, 0x02200000, None)
    if handle == w.HANDLE(-1).value:
        raise c.WinError(c.get_last_error())
    # Garder chaque ancêtre ouvert sans FILE_SHARE_DELETE.
    with ExitStack() as stack:
        stack.callback(kernel.CloseHandle, handle)
        inspect(handle)
        for part in parts:
            handle = relative(handle, part, directory=True)
            stack.callback(kernel.CloseHandle, handle)
            inspect(handle, part)
        yield handle


def entries(folder):
    # FILE_FULL_DIR_INFO (FileFullDirectoryInfo) : nom UTF-16 à l'offset 68.
    buffer = c.create_string_buffer(65536)
    while kernel.GetFileInformationByHandleEx(folder, 14, buffer, len(buffer)):
        offset = 0
        while True:
            flags = w.DWORD.from_buffer(buffer, offset + 56).value
            length = w.DWORD.from_buffer(buffer, offset + 60).value
            start = offset + 68
            if not flags & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                name = buffer[start:start + length].decode("utf-16-le")
                yield name, bool(flags & stat.FILE_ATTRIBUTE_DIRECTORY)
            step = w.DWORD.from_buffer(buffer, offset).value
            if not step:
                break
            offset += step
    if c.get_last_error() != 18:  # ERROR_NO_MORE_FILES
        raise c.WinError(c.get_last_error())


@contextmanager
def source(folder, name, save):
    handle = relative(folder, name, save=save)
    try:
        info = inspect(handle, name)
        if save and info.attributes & (stat.FILE_ATTRIBUTE_READONLY | stat.FILE_ATTRIBUTE_ENCRYPTED):
            raise ValueError()
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except BaseException:
        kernel.CloseHandle(handle)
        raise
    with os.fdopen(fd, "rb") as stream:
        yield stream


def permissions(handle):
    # Créer le temporaire avec la DACL existante, sans hériter de droits plus
    # larges du dossier. Pas de repli sur un fichier accessible à tous.
    size = w.DWORD()
    security.GetKernelObjectSecurity(handle, 4, None, 0, c.byref(size))  # DACL_SECURITY_INFORMATION
    descriptor = c.create_string_buffer(size.value)
    if not security.GetKernelObjectSecurity(handle, 4, descriptor, len(descriptor), c.byref(size)):
        raise c.WinError(c.get_last_error())
    if not security.SetSecurityDescriptorControl(descriptor, 0x1000, 0x1000):  # SE_DACL_PROTECTED
        raise c.WinError(c.get_last_error())
    return descriptor


def replace(folder, name, source_file, info, content):
    original = msvcrt.get_osfhandle(source_file.fileno())
    # Un remplacement ne doit pas retirer un Zone.Identifier ou détruire
    # un autre flux NTFS. FILE_STREAM_INFO : nom UTF-16 à l'offset 24.
    streams = c.create_string_buffer(65536)
    if not kernel.GetFileInformationByHandleEx(original, 7, streams, len(streams)):
        raise c.WinError(c.get_last_error())
    length = w.DWORD.from_buffer(streams, 4).value
    if w.DWORD.from_buffer(streams).value or streams[24:24 + length] != "::$DATA".encode("utf-16-le"):
        raise ValueError()
    temp = ".octave-" + os.urandom(16).hex()
    handle = relative(folder, temp, descriptor=c.cast(permissions(original), w.LPVOID))
    io = (c.c_size_t * 2)()
    renamed = False
    try:
        written = w.DWORD()
        if not kernel.WriteFile(w.HANDLE(handle), content, len(content), c.byref(written), None) or written.value != len(content):
            raise c.WinError(c.get_last_error())
        if not kernel.FlushFileBuffers(w.HANDLE(handle)):
            raise c.WinError(c.get_last_error())
        current = relative(folder, name)
        try:
            inspect(current, name)
            first, second = c.create_string_buffer(24), c.create_string_buffer(24)
            for file, data in ((original, first), (current, second)):
                if not kernel.GetFileInformationByHandleEx(file, 18, data, len(data)):  # FileIdInfo
                    raise c.WinError(c.get_last_error())
            if first.raw != second.raw or os.fstat(source_file.fileno()).st_nlink != info.st_nlink:
                return False
        finally:
            kernel.CloseHandle(current)
        # FileRenameInformationEx : REPLACE_IF_EXISTS | POSIX_SEMANTICS.
        # L'ancien descripteur reste lisible ; le nouveau nom est publié d'un coup.
        target = Rename(3, folder, len(name.encode("utf-16-le")), name)
        check(nt.NtSetInformationFile(handle, io, c.byref(target), c.sizeof(target), 65))
        renamed = True
    finally:
        try:
            if not renamed:
                delete = c.c_ubyte(1)
                check(nt.NtSetInformationFile(handle, io, c.byref(delete), 1, 13))
        finally:
            kernel.CloseHandle(handle)
    return True
