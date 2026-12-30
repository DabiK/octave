"""Isolated, synchronous Win32 primitives for the host. Never loads user or kernel code."""
import ctypes as c
from ctypes import wintypes as w
import json
import os
from pathlib import PureWindowsPath
import sys

kernel = c.WinDLL("kernel32", use_last_error=True)
security = c.WinDLL("advapi32", use_last_error=True)
ptr = c.c_void_p
out = c.POINTER(ptr)


def api(dll, name, result, *args):
    function = getattr(dll, name)
    function.restype = result
    function.argtypes = args
    return function


def require(success):
    if not success:
        raise c.WinError(c.get_last_error())


free = api(kernel, "LocalFree", ptr, ptr)
close = api(kernel, "CloseHandle", w.BOOL, ptr)
attributes = api(kernel, "GetFileAttributesW", w.DWORD, w.LPCWSTR)
move = api(kernel, "MoveFileExW", w.BOOL, w.LPCWSTR, w.LPCWSTR, w.DWORD)
open_process = api(kernel, "OpenProcess", ptr, w.DWORD, w.BOOL, w.DWORD)
times = api(kernel, "GetProcessTimes", w.BOOL, ptr, ptr, ptr, ptr, ptr)
open_token = api(security, "OpenProcessToken", w.BOOL, ptr, w.DWORD, out)
token_info = api(security, "GetTokenInformation", w.BOOL, ptr, w.DWORD, ptr, w.DWORD, ptr)
sid_text = api(security, "ConvertSidToStringSidW", w.BOOL, ptr, out)
get_security = api(security, "GetNamedSecurityInfoW", w.DWORD, w.LPCWSTR, w.DWORD, w.DWORD, out, out, out, out, out)
get_ace = api(security, "GetAce", w.BOOL, ptr, w.DWORD, out)
from_sddl = api(security, "ConvertStringSecurityDescriptorToSecurityDescriptorW", w.BOOL, w.LPCWSTR, w.DWORD, out, ptr)
create_directory = api(kernel, "CreateDirectoryW", w.BOOL, w.LPCWSTR, ptr)


def sid(address):
    text = ptr()
    require(sid_text(address, c.byref(text)))
    try:
        return c.wstring_at(text)
    finally:
        free(text)


def user_sid():
    token, size = ptr(), w.DWORD()
    require(open_token(-1, 8, c.byref(token)))  # Current process, TOKEN_QUERY
    try:
        token_info(token, 1, None, 0, c.byref(size))  # TokenUser
        data = c.create_string_buffer(size.value)
        require(token_info(token, 1, data, size, c.byref(size)))
        return sid(ptr.from_buffer(data))  # TOKEN_USER starts with SID_AND_ATTRIBUTES.Sid
    finally:
        close(token)


user = user_sid()
# SYSTEM, Administrators and the current owner. CREATOR OWNER is only an inheritance placeholder.
trusted = {user, "S-1-5-18", "S-1-5-32-544", "S-1-3-4"}


class SecurityAttributes(c.Structure):
    _fields_ = [("length", w.DWORD), ("descriptor", ptr), ("inherit_handle", w.BOOL)]


def mkdir_private(path):
    # mkdir(0700) on CPython 3.14 uses OWNER RIGHTS and the token's default owner,
    # which can be a group on elevated Windows. Bind both owner and inheritable
    # permissions to TokenUser at creation. Never rewrite an existing object's ACL.
    sddl = f"O:{user}D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;{user})"
    descriptor = ptr()
    require(from_sddl(sddl, 1, c.byref(descriptor), None))
    try:
        attrs = SecurityAttributes(c.sizeof(SecurityAttributes), descriptor, False)
        if not create_directory(path, c.byref(attrs)) and c.get_last_error() != 183:  # ERROR_ALREADY_EXISTS
            raise c.WinError(c.get_last_error())
    finally:
        free(descriptor)


class ACL(c.Structure):
    _fields_ = [("revision", w.BYTE), ("reserved", w.BYTE), ("size", w.WORD), ("count", w.WORD), ("reserved2", w.WORD)]


class Allow(c.Structure):
    _fields_ = [("type", w.BYTE), ("flags", w.BYTE), ("size", w.WORD), ("mask", w.DWORD), ("sid", w.DWORD)]


def private_acl(path, directory):
    owner, acl, descriptor = ptr(), ptr(), ptr()
    # SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION
    error = get_security(path, 1, 5, c.byref(owner), None, c.byref(acl), None, c.byref(descriptor))
    if error:
        raise c.WinError(error)
    try:
        owner_sid = sid(owner) if owner else None
        if owner_sid != user:
            return -10 if owner_sid == "S-1-5-32-544" else -11
        if not acl:
            return -12  # A NULL DACL grants everyone full control.
        inheritable = False
        for index in range(ACL.from_address(acl.value).count):
            address = ptr()
            require(get_ace(acl, index, c.byref(address)))
            rule = Allow.from_address(address.value)
            if rule.type == 1:  # ACCESS_DENIED_ACE
                continue
            if rule.type != 0:  # Only ordinary ACCESS_ALLOWED_ACE has this layout.
                return -13
            trustee = sid(address.value + Allow.sid.offset)
            if trustee == "S-1-3-0" and rule.flags & 8:  # CREATOR OWNER, INHERIT_ONLY
                continue
            if trustee not in trusted:
                return -14
            # Files and directories created by Node inherit this DACL. Do not let
            # it silently run out after one generation (NO_PROPAGATE_INHERIT).
            if trustee in (user, "S-1-3-4") and rule.flags & 7 == 3:
                inheritable = True
        return 1 if not directory or inheritable else -15
    finally:
        free(descriptor)


def local(path):
    parsed = PureWindowsPath(path)
    if not parsed.is_absolute() or len(parsed.drive) != 2 or ":" in path[2:] or "\x00" in path:
        raise ValueError()
    return "\\\\?\\" + path


def check(path, directory, create):
    local(path)
    # GetFileAttributes, unlike lstat, also detects non-symlink reparse tags.
    current = path[:3]
    for part in path[3:].split("\\"):
        if not part or part.endswith((" ", ".")):
            raise ValueError()
        current = os.path.join(current, part)
        name = local(current)
        flags = attributes(name)
        if flags == 0xffffffff:
            if c.get_last_error() not in (2, 3):
                raise c.WinError(c.get_last_error())
            if not create:
                return 0
            mkdir_private(name)
            flags = attributes(name)
        if flags == 0xffffffff:
            raise c.WinError(c.get_last_error())
        if flags & 0x400:
            return -16
        if bool(flags & 0x10) != (current != path or directory):
            return -17
    if not directory and os.lstat(name).st_nlink != 1:
        return -18
    return private_acl(name, directory)


def started(pid):
    process = open_process(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    require(process)
    try:
        creation, end, system, user_time = (c.c_ulonglong() for _ in range(4))
        require(times(process, c.byref(creation), c.byref(end), c.byref(system), c.byref(user_time)))
        return creation.value  # FILETIME: exact, independent of locale and time zone
    finally:
        close(process)


def dispatch(op, *args):
    if op == "started":
        return started(*args)
    if op == "check":
        return check(*args)
    if op == "move":
        source, target, replace = args
        # MOVEFILE_WRITE_THROUGH and optional MOVEFILE_REPLACE_EXISTING; never copy across volumes.
        require(move(local(source), local(target), 8 | int(replace)))
        return 1
    raise ValueError()


for line in sys.stdin.buffer:
    try:
        reply = dispatch(*json.loads(line))
    except FileExistsError:
        reply = -2
    except OSError as error:
        code = getattr(error, "winerror", None)
        reply = -1000 - code if code and 0 < code <= 65535 else -19
    except ValueError:
        reply = -20
    except (TypeError, c.ArgumentError):
        reply = -21
    except Exception:
        reply = -1  # No command data, paths or credentials on stderr.
    print(reply, flush=True)
